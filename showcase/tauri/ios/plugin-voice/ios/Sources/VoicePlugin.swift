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
}
class SpeakArgs: Decodable {
  let text: String
  let locale: String?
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
  private let synth = AVSpeechSynthesizer()
  private var queued = 0  // utterances not yet spoken to the end

  @objc public override func load(webview: WKWebView) {
    synth.delegate = self
  }

  private func emit(_ data: JsonObject) {
    channel?.send(data)
  }

  // One session for both directions: the reply plays on the speaker (not the earpiece), also over Bluetooth.
  private func session() throws {
    let s = AVAudioSession.sharedInstance()
    try s.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetooth])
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

  @objc public func listen(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(ListenArgs.self)
    DispatchQueue.main.async {
      if self.listening {
        invoke.resolve(["ok": true])
        return
      }
      // Talking over her stops her.
      self.quiet()
      let locale = args.locale.map { Locale(identifier: $0) } ?? Locale.current
      guard let recognizer = SFSpeechRecognizer(locale: locale) ?? SFSpeechRecognizer(), recognizer.isAvailable else {
        invoke.reject("Speech recognition isn't available right now")
        return
      }
      do {
        try self.session()
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        let input = self.engine.inputNode
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 1024, format: input.outputFormat(forBus: 0)) { buffer, _ in
          request.append(buffer)
        }
        self.engine.prepare()
        try self.engine.start()
        self.request = request
        self.heard = ""
        self.listening = true
        self.task = recognizer.recognitionTask(with: request) { result, error in
          DispatchQueue.main.async {
            // A late callback from an earlier recording must not end this one.
            guard self.request === request else { return }
            if let result = result {
              self.heard = result.bestTranscription.formattedString
              if result.isFinal {
                self.finish()
              } else {
                self.emit(["t": "partial", "text": self.heard])
              }
            } else if error != nil {
              // Silence ends as an error ("no speech detected"): what was heard so far (maybe nothing) is the answer.
              self.finish()
            }
          }
        }
        invoke.resolve(["ok": true])
      } catch {
        self.stopAudio()
        invoke.reject("I can't use the microphone: \(error.localizedDescription)")
      }
    }
  }

  private func stopAudio() {
    if engine.isRunning { engine.stop() }
    engine.inputNode.removeTap(onBus: 0)
  }

  // The recording is over: say what was heard, once.
  private func finish() {
    guard listening else { return }
    listening = false
    stopAudio()
    task?.cancel()
    task = nil
    request = nil
    emit(["t": "final", "text": heard])
  }

  // Done talking: the recognizer gets the end of the audio and answers with the final text (finish()).
  @objc public func stopListening(_ invoke: Invoke) {
    DispatchQueue.main.async {
      if self.listening {
        self.stopAudio()
        self.request?.endAudio()
        // If the recognizer never answers, what was heard so far stands.
        let pending = self.request
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) {
          if self.listening && self.request === pending { self.finish() }
        }
      }
      invoke.resolve(["ok": true])
    }
  }

  @objc public func speak(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(SpeakArgs.self)
    DispatchQueue.main.async {
      let text = args.text.trimmingCharacters(in: .whitespacesAndNewlines)
      if text.isEmpty || self.listening {
        invoke.resolve(["ok": true])
        return
      }
      try? self.session()
      let utterance = AVSpeechUtterance(string: text)
      utterance.voice = AVSpeechSynthesisVoice(language: args.locale ?? AVSpeechSynthesisVoice.currentLanguageCode())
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

@_cdecl("init_plugin_voice")
public func initPlugin() -> Plugin {
  return VoicePlugin()
}
