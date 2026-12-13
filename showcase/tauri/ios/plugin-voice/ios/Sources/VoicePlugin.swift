// Jarvis's voice on iOS: Apple's speech recognition (what you say → text) and synthesis (her reply → speech), and
// the Anthropic key in the Keychain. Everything it reports goes down one channel (see src/lib.rs for the messages).
import AVFoundation
import Security
import Speech
import SwiftRs
import Tauri
import UIKit
import WebKit

class WatchArgs: Decodable {
  let channel: Channel
}
class ListenArgs: Decodable {
  let locale: String?
  let auto: Bool?  // end by itself when the speaker goes quiet
  let barge: Bool?  // listen while Jarvis talks: real words stop her (see listen)
}
class StopArgs: Decodable {
  let discard: Bool?
}
class SpeakArgs: Decodable {
  let text: String
  let locale: String?
}
class LiveOpenArgs: Decodable {
  let url: String
  let bearer: String
}
class LiveSendArgs: Decodable {
  let text: String
}
class LiveMicArgs: Decodable {
  let rate: Double
  let play: Double?  // the rate her voice will come at
  let before: String  // each piece of microphone audio goes into the socket as before + base64 + after
  let after: String
}
class LivePlayArgs: Decodable {
  let pcm: String
  let rate: Double
}
class SecretArgs: Decodable {
  let name: String
  let value: String?
}

class VoicePlugin: Plugin, AVSpeechSynthesizerDelegate {
  private var channel: Channel?
  private let engine = AVAudioEngine()
  private var request: SFSpeechAudioBufferRecognitionRequest?
  private var task: SFSpeechRecognitionTask?
  private var listening = false
  private var heard = ""
  private var auto = false
  private var barge = false
  private var timer: DispatchWorkItem?  // the one wait in force: for a first word, or for the quiet after the last
  private var cleaned = false  // voice processing (echo cancelling) is on
  // A barge needs two words close together: `base` words had been heard when the current two-second window opened
  // (`since`), `words` is the count so far, and `skip` is how many leading words weren't yours (her voice leaking in).
  private var base = 0
  private var words = 0
  private var since = Date()
  private var skip = 0
  private let synth = AVSpeechSynthesizer()
  private var queued = 0  // utterances not yet spoken to the end

  // How long a pause ends what you were saying, and how long to wait for a first word before giving up.
  private let quietAfterSpeech = 1.4
  private let quietAtStart = 8.0

  @objc public override func load(webview: WKWebView) {
    synth.delegate = self
  }

  private func emit(_ data: JsonObject) {
    channel?.send(data)
  }

  // One session for both directions: the reply plays on the speaker (not the earpiece), also over Bluetooth.
  // voiceChat: the system takes Jarvis's own voice out of what the microphone hears.
  private func session() throws {
    let s = AVAudioSession.sharedInstance()
    try s.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetooth])
    try s.setActive(true, options: .notifyOthersOnDeactivation)
  }

  @objc public func watch(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(WatchArgs.self)
    DispatchQueue.main.async {
      self.channel = args.channel
      invoke.resolve(["ok": true])
    }
  }

  @objc public func authorize(_ invoke: Invoke) {
    SFSpeechRecognizer.requestAuthorization { status in
      AVAudioSession.sharedInstance().requestRecordPermission { mic in
        invoke.resolve(["mic": mic, "speech": status == .authorized])
      }
    }
  }

  // Wait `seconds`, then run `then`, unless another wait or the end of the recording comes first.
  private func wait(_ seconds: Double, _ then: @escaping () -> Void) {
    timer?.cancel()
    let pending = request
    let item = DispatchWorkItem { [weak self] in
      guard let self = self, self.listening, self.request === pending else { return }
      then()
    }
    timer = item
    DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: item)
  }

  // listen: start hearing. auto: the recording ends by itself, a moment after you stop talking (or after a while
  // of nothing at all, with an empty text). barge: Jarvis is thinking or talking and keeps going; once two words
  // are heard she goes quiet ({t:'barge'}) and they become what you're saying. Asking again without barge while
  // a barge recording runs starts a clean one (what it half-heard of her own voice is dropped).
  @objc public func listen(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(ListenArgs.self)
    DispatchQueue.main.async {
      let barge = args.barge ?? false
      if self.listening {
        if self.barge && !barge {
          self.drop()
        } else {
          invoke.resolve(["ok": true])
          return
        }
      }
      // Talking over her stops her.
      if !barge { self.quiet() }
      let locale = args.locale.map { Locale(identifier: $0) } ?? Locale.current
      guard let recognizer = SFSpeechRecognizer(locale: locale) ?? SFSpeechRecognizer(), recognizer.isAvailable else {
        invoke.reject("Speech recognition isn't available right now")
        return
      }
      do {
        try self.session()
        let input = self.engine.inputNode
        if !self.cleaned {
          do { try input.setVoiceProcessingEnabled(true); self.cleaned = true } catch { /* asked again next time */ }
        }
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 1024, format: nil) { buffer, _ in
          request.append(buffer)
        }
        self.engine.prepare()
        try self.engine.start()
        self.request = request
        self.heard = ""
        self.base = 0; self.words = 0; self.skip = 0; self.since = Date()
        self.listening = true
        self.auto = args.auto ?? false
        self.barge = barge
        self.task = recognizer.recognitionTask(with: request) { result, error in
          DispatchQueue.main.async {
            // A late callback from an earlier recording must not end this one.
            guard self.request === request else { return }
            if let result = result {
              self.heard = result.bestTranscription.formattedString
              if result.isFinal {
                self.finish()
              } else {
                self.partial()
              }
            } else if error != nil {
              // Silence ends as an error ("no speech detected"): what was heard so far (maybe nothing) is the answer.
              self.finish()
            }
          }
        }
        if self.auto && !barge { self.wait(self.quietAtStart) { self.finish() } }
        invoke.resolve(["ok": true])
      } catch {
        self.stopAudio()
        invoke.reject("I can't use the microphone: \(error.localizedDescription)")
      }
    }
  }

  // Words so far. In a barge recording a single word may be her own voice leaking in or a cough: two are you.
  // The two must come within two seconds of each other, or a stray word now and another a minute later would add up.
  private func partial() {
    if barge {
      let count = heard.split(whereSeparator: { $0 == " " }).count
      if Date().timeIntervalSince(since) > 2 { base = words; since = Date() }
      words = count
      guard count - base >= 2 else { return }
      skip = base
      barge = false
      quiet()
      emit(["t": "barge"])
    }
    emit(["t": "partial", "text": yours()])
    if auto { wait(quietAfterSpeech) { self.wrapUp() } }
  }

  private func stopAudio() {
    if engine.isRunning { engine.stop() }
    engine.inputNode.removeTap(onBus: 0)
  }

  // End the recording and say nothing about it.
  private func drop() {
    timer?.cancel()
    timer = nil
    listening = false
    barge = false
    stopAudio()
    task?.cancel()
    task = nil
    request = nil
    heard = ""
  }

  // The recording is over: say what was heard, once.
  private func finish() {
    guard listening else { return }
    let text = yours()
    drop()
    emit(["t": "final", "text": text])
  }

  // Done talking: the recognizer gets the end of the audio and answers with the final text (finish()).
  private func wrapUp() {
    guard listening else { return }
    timer?.cancel()
    stopAudio()
    request?.endAudio()
    // If the recognizer never answers, what was heard so far stands.
    let pending = request
    DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) {
      if self.listening && self.request === pending { self.finish() }
    }
  }

  // stopListening: done talking (the final text follows), or with discard: forget this recording.
  @objc public func stopListening(_ invoke: Invoke) {
    let discard = (try? invoke.parseArgs(StopArgs.self))?.discard ?? false
    DispatchQueue.main.async {
      if discard { self.drop() } else { self.wrapUp() }
      invoke.resolve(["ok": true])
    }
  }

  // The best voice this iPhone has for the language: a premium or enhanced one when the user has downloaded it
  // (Settings, Accessibility, Spoken Content, Voices), else the standard one.
  // What you said: the words heard, without the ones that came before you cut in.
  private func yours() -> String {
    skip == 0 ? heard : heard.split(whereSeparator: { $0 == " " }).dropFirst(skip).joined(separator: " ")
  }

  private func voice(_ language: String) -> AVSpeechSynthesisVoice? {
    let wanted = language.replacingOccurrences(of: "_", with: "-").lowercased()
    let short = String(wanted.prefix(2))
    let all = AVSpeechSynthesisVoice.speechVoices()
    let exact = all.filter { $0.language.lowercased() == wanted }
    let near = exact.isEmpty ? all.filter { $0.language.lowercased().hasPrefix(short) } : exact
    // Only a better voice than the standard ones beats the system's own choice for the language.
    let best = near.max { $0.quality.rawValue < $1.quality.rawValue }
    if let best = best, best.quality != .default { return best }
    return AVSpeechSynthesisVoice(language: language) ?? best
  }

  @objc public func speak(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(SpeakArgs.self)
    DispatchQueue.main.async {
      let text = args.text.trimmingCharacters(in: .whitespacesAndNewlines)
      // While you talk she says nothing; a barge recording is her listening for you as she talks.
      if text.isEmpty || (self.listening && !self.barge) {
        invoke.resolve(["ok": true])
        return
      }
      try? self.session()
      let utterance = AVSpeechUtterance(string: text)
      utterance.voice = self.voice(args.locale ?? AVSpeechSynthesisVoice.currentLanguageCode())
      self.queued += 1
      self.synth.speak(utterance)
      invoke.resolve(["ok": true])
    }
  }

  private func quiet() {
    let was = queued > 0
    queued = 0
    if synth.isSpeaking { synth.stopSpeaking(at: .immediate) }
    if was { emit(["t": "spoken"]) }
  }

  @objc public func hush(_ invoke: Invoke) {
    DispatchQueue.main.async {
      self.quiet()
      invoke.resolve(["ok": true])
    }
  }

  private func said() {
    DispatchQueue.main.async {
      guard self.queued > 0 else { return }
      self.queued -= 1
      if self.queued == 0 { self.emit(["t": "spoken"]) }
    }
  }
  public func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
    said()
  }
  public func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
    said()
  }

  // ---------- a live voice call (LiveCall.swift): the page speaks the protocol, this carries it ----------
  private lazy var call = LiveCall { [weak self] data in self?.emit(data) }

  @objc public func liveOpen(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(LiveOpenArgs.self)
    DispatchQueue.main.async {
      guard let url = URL(string: args.url) else {
        invoke.reject("That isn't an address")
        return
      }
      // A call has the microphone and the speaker to itself.
      self.drop()
      self.quiet()
      self.call.open(url: url, bearer: args.bearer)
      invoke.resolve(["ok": true])
    }
  }

  @objc public func liveSend(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(LiveSendArgs.self)
    DispatchQueue.main.async {
      self.call.send(args.text)
      invoke.resolve(["ok": true])
    }
  }

  @objc public func liveMic(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(LiveMicArgs.self)
    DispatchQueue.main.async {
      do {
        try self.call.startMic(rate: args.rate, play: args.play, before: args.before, after: args.after)
        invoke.resolve(["ok": true])
      } catch {
        invoke.reject("I can't use the microphone: \(error.localizedDescription)")
      }
    }
  }

  @objc public func livePlay(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(LivePlayArgs.self)
    DispatchQueue.main.async {
      do {
        try self.call.play(pcm: args.pcm, rate: args.rate)
        invoke.resolve(["ok": true])
      } catch {
        invoke.reject("I can't play her voice: \(error.localizedDescription)")
      }
    }
  }

  @objc public func liveRing(_ invoke: Invoke) {
    DispatchQueue.main.async {
      self.call.ring()
      invoke.resolve(["ok": true])
    }
  }

  @objc public func liveFlush(_ invoke: Invoke) {
    DispatchQueue.main.async {
      self.call.flush()
      invoke.resolve(["ok": true])
    }
  }

  @objc public func liveClose(_ invoke: Invoke) {
    DispatchQueue.main.async {
      self.call.close()
      invoke.resolve(["ok": true])
    }
  }

  // ---------- the camera: one QR code (the setup code Jarvis on the computer shows) ----------
  private var scanning = false

  @objc public func scan(_ invoke: Invoke) {
    guard AVCaptureDevice.default(for: .video) != nil else {
      invoke.reject("This device has no camera. Paste the setup code instead.")
      return
    }
    AVCaptureDevice.requestAccess(for: .video) { allowed in
      DispatchQueue.main.async {
        guard allowed else {
          invoke.reject("Jarvis needs the camera to scan the code. Turn it on in Settings, under Jarvis, or paste the code instead.")
          return
        }
        guard !self.scanning, let host = self.manager.viewController else {
          invoke.reject("The camera is already open")
          return
        }
        self.scanning = true
        let scanner = ScannerController()
        // The whole screen on an iPad too, where a presented view is a sheet in the middle unless told otherwise.
        scanner.modalPresentationStyle = .fullScreen
        scanner.done = { text in
          self.scanning = false
          invoke.resolve(["text": text ?? ""])
        }
        host.present(scanner, animated: true)
      }
    }
  }

  // ---------- Keychain: this device only, readable while it's unlocked ----------
  private func query(_ name: String) -> [String: Any] {
    return [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: Bundle.main.bundleIdentifier ?? "jarvis",
      kSecAttrAccount as String: name,
    ]
  }

  @objc public func secretSet(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(SecretArgs.self)
    SecItemDelete(query(args.name) as CFDictionary)
    let value = args.value ?? ""
    if !value.isEmpty {
      var item = query(args.name)
      item[kSecValueData as String] = Data(value.utf8)
      item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
      let status = SecItemAdd(item as CFDictionary, nil)
      if status != errSecSuccess {
        invoke.reject("The Keychain refused to save it (\(status))")
        return
      }
    }
    invoke.resolve(["ok": true])
  }

  @objc public func secretGet(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(SecretArgs.self)
    var q = query(args.name)
    q[kSecReturnData as String] = true
    q[kSecMatchLimit as String] = kSecMatchLimitOne
    var out: CFTypeRef?
    let status = SecItemCopyMatching(q as CFDictionary, &out)
    if status == errSecSuccess, let data = out as? Data {
      invoke.resolve(["value": String(decoding: data, as: UTF8.self)])
    } else {
      invoke.resolve(["value": ""])
    }
  }
}

// The camera, full screen, until it sees a QR code or the user closes it. `done` is called once, with the code's
// text or nil. What the code says is the page's to check: this only reads it.
class ScannerController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
  var done: ((String?) -> Void)?
  private let capture = AVCaptureSession()
  private let queue = DispatchQueue(label: "jarvis.scan")
  private var preview: AVCaptureVideoPreviewLayer?
  private var finished = false

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .black
    if let camera = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: camera), capture.canAddInput(input) {
      capture.addInput(input)
      let output = AVCaptureMetadataOutput()
      if capture.canAddOutput(output) {
        capture.addOutput(output)
        output.setMetadataObjectsDelegate(self, queue: .main)
        if output.availableMetadataObjectTypes.contains(.qr) { output.metadataObjectTypes = [.qr] }
      }
      let layer = AVCaptureVideoPreviewLayer(session: capture)
      layer.videoGravity = .resizeAspectFill
      view.layer.addSublayer(layer)
      preview = layer
    }
    let hint = UILabel()
    hint.text = "Point the camera at the code on your computer"
    hint.textColor = .white
    hint.textAlignment = .center
    hint.numberOfLines = 0
    hint.font = .preferredFont(forTextStyle: .subheadline)
    let cancel = UIButton(type: .system)
    cancel.setTitle("Cancel", for: .normal)
    cancel.setTitleColor(.white, for: .normal)
    cancel.titleLabel?.font = .preferredFont(forTextStyle: .headline)
    cancel.addTarget(self, action: #selector(cancelled), for: .touchUpInside)
    for v in [hint, cancel] {
      v.translatesAutoresizingMaskIntoConstraints = false
      view.addSubview(v)
    }
    let safe = view.safeAreaLayoutGuide
    NSLayoutConstraint.activate([
      hint.topAnchor.constraint(equalTo: safe.topAnchor, constant: 24),
      hint.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: 24),
      hint.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -24),
      cancel.bottomAnchor.constraint(equalTo: safe.bottomAnchor, constant: -24),
      cancel.centerXAnchor.constraint(equalTo: safe.centerXAnchor),
      cancel.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
    ])
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    preview?.frame = view.bounds
    // The picture stays upright when the device is held on its side (an iPad turns; the camera does not).
    if let connection = preview?.connection, connection.isVideoOrientationSupported {
      switch view.window?.windowScene?.interfaceOrientation {
      case .landscapeLeft: connection.videoOrientation = .landscapeLeft
      case .landscapeRight: connection.videoOrientation = .landscapeRight
      case .portraitUpsideDown: connection.videoOrientation = .portraitUpsideDown
      default: connection.videoOrientation = .portrait
      }
    }
  }

  override func viewWillAppear(_ animated: Bool) {
    super.viewWillAppear(animated)
    queue.async { if !self.capture.isRunning { self.capture.startRunning() } }
  }

  // Also the way out however the view goes away.
  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    queue.async { if self.capture.isRunning { self.capture.stopRunning() } }
    report(nil)
  }

  private func report(_ text: String?) {
    guard !finished else { return }
    finished = true
    done?(text)
    done = nil
  }

  @objc private func cancelled() {
    dismiss(animated: true)
  }

  func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from connection: AVCaptureConnection) {
    guard !finished, let code = objects.first as? AVMetadataMachineReadableCodeObject, code.type == .qr, let text = code.stringValue else { return }
    report(text)
    dismiss(animated: true)
  }
}

@_cdecl("init_plugin_voice")
public func initPlugin() -> Plugin {
  return VoicePlugin()
}
