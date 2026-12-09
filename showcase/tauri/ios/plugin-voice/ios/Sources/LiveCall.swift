// A live voice call's native half: one WebSocket to the provider (opened with the key Rust read from the Keychain,
// so the page never holds it), the microphone going into it and her voice coming out of the speaker. The page speaks
// the provider's protocol (the sidecar's realtime.mjs); this only carries text frames both ways, and audio:
//   mic      → PCM16 mono at the asked rate, in 100 ms pieces, each wrapped in the page's `before`/`after` text and
//              sent straight into the socket (not through the page: that many messages a second would be wasted trips)
//   play     ← base64 PCM16 mono from the page, queued on a player; flush drops what hasn't played yet (you cut in)
// Both run on one engine with voice processing on, so her voice is taken out of what the microphone hears.
// What it reports (see src/lib.rs): {t:'live', e:'open' | 'message' | 'close' | 'played' | 'level', ...}.
import AVFoundation
import Tauri

final class LiveCall: NSObject, URLSessionWebSocketDelegate {
  private let emit: (JsonObject) -> Void
  private var session: URLSession?
  private var socket: URLSessionWebSocketTask?
  private var failure = ""  // why the socket never opened, for the close that follows

  private let engine = AVAudioEngine()
  private let player = AVAudioPlayerNode()
  private var wired = false  // the player is attached and voice processing asked for
  private var active = false  // the audio session is set up for this call
  private var playFormat: AVAudioFormat?
  private var queued = 0  // buffers scheduled and not yet played
  private var epoch = 0  // a flush starts another: buffers of an earlier one don't count
  private var micOn = false
  private var before = ""
  private var after = ""
  private var held = Data()  // mic audio not yet sent (touched only by the tap)

  init(emit: @escaping (JsonObject) -> Void) {
    self.emit = emit
  }

  // ---------- the socket ----------
  func open(url: URL, bearer: String) {
    close()
    var request = URLRequest(url: url)
    request.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization")
    request.timeoutInterval = 20
    let session = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: .main)
    let socket = session.webSocketTask(with: request)
    self.session = session
    self.socket = socket
    failure = ""
    socket.resume()
    receive(socket)
  }

  private func receive(_ socket: URLSessionWebSocketTask) {
    socket.receive { [weak self] result in
      DispatchQueue.main.async {
        guard let self = self, self.socket === socket else { return }
        guard case .success(let message) = result else { return }  // a failure ends in didCompleteWithError
        if case .string(let text) = message { self.emit(["t": "live", "e": "message", "data": text]) }
        self.receive(socket)
      }
    }
  }

  func send(_ text: String) {
    socket?.send(.string(text)) { _ in }
  }

  /// Hang up: the socket and the audio. Nothing is reported for a socket closed from here.
  func close() {
    stopAudio()
    let old = socket
    socket = nil
    old?.cancel(with: .normalClosure, reason: nil)
    session?.invalidateAndCancel()
    session = nil
  }

  private func ended(_ task: URLSessionTask, code: Int, reason: String) {
    guard task === socket else { return }
    socket = nil
    session?.finishTasksAndInvalidate()
    session = nil
    stopAudio()
    emit(["t": "live", "e": "close", "code": code, "reason": reason])
  }

  func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
    guard webSocketTask === socket else { return }
    emit(["t": "live", "e": "open"])
  }

  func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
    ended(webSocketTask, code: closeCode.rawValue, reason: reason.flatMap { String(data: $0, encoding: .utf8) } ?? "")
  }

  // The handshake was refused, or the connection broke. The HTTP status is put in words the page's adapter knows
  // ("response: 401" is a bad key).
  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard let error = error else { return }
    var reason = error.localizedDescription
    if let http = task.response as? HTTPURLResponse, http.statusCode != 101 { reason = "Unexpected server response: \(http.statusCode)" }
    ended(task, code: 1006, reason: reason)
  }

  // ---------- the ringing tone: something to hear while the call connects ----------
  // Its own small player, apart from the call's engine, so nothing about the call's audio depends on it. It stops
  // the moment the microphone starts (she can hear you) or the call ends.
  private var ringer: AVAudioPlayer?

  func ring() {
    if ringer != nil { return }
    do {
      try audioSession()
      let player = try AVAudioPlayer(data: LiveCall.ringTone())
      player.numberOfLoops = -1
      player.volume = 1
      player.play()
      ringer = player
    } catch { /* no tone: the call goes on without it */ }
  }

  func stopRing() {
    ringer?.stop()
    ringer = nil
  }

  /// She picked up: a note that is sounding is let finish, so a call that connects at once is still heard to ring.
  private func answerRing() {
    guard let player = ringer, player.isPlaying, player.currentTime < LiveCall.ringNote else { return stopRing() }
    player.numberOfLoops = 0
  }

  private static let ringNote = 1.5

  // The tone you hear while the other end rings, as a WAV in memory: 1.5 s of 425 Hz, 3 s quiet. Its overtones
  // are what a phone's small speaker carries; the plain note alone is barely heard on it.
  private static func ringTone() -> Data {
    let rate = 24000.0
    let parts: [(seconds: Double, sounding: Bool)] = [(ringNote, true), (3.0, false)]
    var samples = [Int16]()
    for part in parts {
      let n = Int(part.seconds * rate)
      for i in 0..<n {
        guard part.sounding else {
          samples.append(0)
          continue
        }
        // Eased in and out over 30 ms, so the note doesn't click.
        let edge = min(1, Double(min(i, n - 1 - i)) / (0.03 * rate))
        let t = 2 * Double.pi * 425 * Double(i) / rate
        let note = (sin(t) + 0.5 * sin(2 * t) + 0.3 * sin(3 * t)) / 1.8
        samples.append(Int16(note * edge * 0.95 * Double(Int16.max)))
      }
    }
    var data = Data()
    func put<T: FixedWidthInteger>(_ v: T) { withUnsafeBytes(of: v.littleEndian) { data.append(contentsOf: $0) } }
    let bytes = UInt32(samples.count * 2)
    data.append(contentsOf: Array("RIFF".utf8)); put(36 + bytes); data.append(contentsOf: Array("WAVEfmt ".utf8))
    put(UInt32(16)); put(UInt16(1)); put(UInt16(1)); put(UInt32(rate)); put(UInt32(rate) * 2); put(UInt16(2)); put(UInt16(16))
    data.append(contentsOf: Array("data".utf8)); put(bytes)
    samples.withUnsafeBufferPointer { data.append(Data(buffer: $0)) }
    return data
  }

  // ---------- audio ----------
  // Once per call: setting the session up again while she talks silences her for a moment, and done for every
  // piece of her voice it left only the end of each sentence to be heard.
  private func audioSession() throws {
    if active { return }
    let s = AVAudioSession.sharedInstance()
    try s.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetooth])
    try s.setActive(true, options: .notifyOthersOnDeactivation)
    active = true
  }

  private func wire() throws {
    try audioSession()
    if !wired {
      try engine.inputNode.setVoiceProcessingEnabled(true)
      engine.attach(player)
      wired = true
    }
  }

  /// The microphone into the socket, from now until stopAudio or close.
  func startMic(rate: Double, play: Double?, before: String, after: String) throws {
    answerRing()
    try wire()
    self.before = before
    self.after = after
    if micOn { return }
    let input = engine.inputNode
    let from = input.outputFormat(forBus: 0)
    guard from.sampleRate > 0, from.channelCount > 0,
      let to = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: rate, channels: 1, interleaved: true),
      let converter = AVAudioConverter(from: from, to: to)
    else { throw NSError(domain: "Jarvis", code: 1, userInfo: [NSLocalizedDescriptionKey: "The microphone isn't available"]) }
    // Voice processing can hand over several channels: the first is the cleaned-up voice.
    if from.channelCount > 1 { converter.channelMap = [0] }
    let piece = Int(rate / 10) * 2  // 100 ms of 16-bit samples, the size xAI's guide asks for
    held = Data()
    input.removeTap(onBus: 0)
    input.installTap(onBus: 0, bufferSize: 2048, format: from) { [weak self] buffer, _ in
      guard let self = self else { return }
      let room = AVAudioFrameCount(Double(buffer.frameLength) * rate / from.sampleRate) + 32
      guard let out = AVAudioPCMBuffer(pcmFormat: to, frameCapacity: room) else { return }
      var fed = false
      var problem: NSError?
      converter.convert(to: out, error: &problem) { _, status in
        if fed {
          status.pointee = .noDataNow
          return nil
        }
        fed = true
        status.pointee = .haveData
        return buffer
      }
      guard problem == nil, out.frameLength > 0, let samples = out.int16ChannelData else { return }
      self.held.append(Data(bytes: samples[0], count: Int(out.frameLength) * 2))
      while self.held.count >= piece {
        let chunk = self.held.prefix(piece)
        self.held.removeFirst(piece)
        self.socket?.send(.string(self.before + chunk.base64EncodedString() + self.after)) { _ in }
      }
    }
    try startEngine()
    micOn = true
    // Her voice's player is connected now, with the engine already running and paused for it, as her first word
    // used to do (and be late for it). Connected before the engine's first start, the microphone comes out silent.
    if let play = play, playFormat?.sampleRate != play,
      let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: play, channels: 1, interleaved: false) {
      engine.pause()
      engine.connect(player, to: engine.mainMixerNode, format: format)
      playFormat = format
      meter(format)
      try engine.start()
    }
  }

  // How loud her voice is as it plays, for the page to draw: {t:'live', e:'level', v} with v from 0 to 1, about
  // twenty times a second while there is sound, and one 0 when it stops.
  private func meter(_ format: AVAudioFormat) {
    player.removeTap(onBus: 0)
    var sounding = false
    player.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
      guard let samples = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return }
      var sum: Float = 0
      for i in 0..<Int(buffer.frameLength) { sum += samples[i] * samples[i] }
      let level = min(1, (sum / Float(buffer.frameLength)).squareRoot() * 4)
      if level < 0.01 && !sounding { return }
      sounding = level >= 0.01
      let v = sounding ? Double(level) : 0
      DispatchQueue.main.async { self?.emit(["t": "live", "e": "level", "v": v]) }
    }
  }

  private func startEngine() throws {
    if engine.isRunning { return }
    engine.prepare()
    try engine.start()
  }

  /// A piece of her voice: base64 PCM16 mono at `rate`.
  func play(pcm: String, rate: Double) throws {
    guard let data = Data(base64Encoded: pcm), data.count >= 2 else { return }
    try wire()
    if playFormat?.sampleRate != rate {
      guard let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: rate, channels: 1, interleaved: false) else { return }
      let running = engine.isRunning
      if running { engine.pause() }
      engine.connect(player, to: engine.mainMixerNode, format: format)
      playFormat = format
      meter(format)
      if running { try engine.start() }
    }
    guard let format = playFormat else { return }
    let frames = data.count / 2
    guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames)), let out = buffer.floatChannelData else { return }
    buffer.frameLength = AVAudioFrameCount(frames)
    data.withUnsafeBytes { raw in
      let samples = raw.bindMemory(to: Int16.self)
      for i in 0..<frames { out[0][i] = Float(Int16(littleEndian: samples[i])) / 32768 }
    }
    try startEngine()
    queued += 1
    let mine = epoch
    player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
      DispatchQueue.main.async {
        guard let self = self, self.epoch == mine else { return }
        self.queued -= 1
        if self.queued == 0 { self.emit(["t": "live", "e": "played"]) }
      }
    }
    if !player.isPlaying { player.play() }
  }

  /// You cut in: what she hasn't said yet is dropped.
  func flush() {
    epoch += 1
    queued = 0
    if wired { player.stop() }
  }

  private func stopAudio() {
    stopRing()
    flush()
    if micOn {
      engine.inputNode.removeTap(onBus: 0)
      micOn = false
    }
    if engine.isRunning { engine.stop() }
    if active {
      active = false
      try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
  }
}
