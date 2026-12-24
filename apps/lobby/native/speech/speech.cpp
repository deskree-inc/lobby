// lobby-speech: turns speech into text on this machine with Moonshine, for Lobby's main process.
//
// Lobby starts one of these and talks to it over its pipes. Nothing here opens a file other than the model's, a
// socket, or the microphone: the audio is what Lobby writes to stdin, and the text goes back on stdout.
//
// stdin, framed: one letter, a 4-byte little-endian length, then that many bytes.
//   O  stream number (uint32)                      a new stream of one person's voice
//   A  stream number (uint32) + float32 samples    audio at 16 kHz, one channel, as it arrives
//   C  stream number (uint32)                      the stream ended: finish its last line
//   T  names and terms, UTF-8, joined by commas    spellings to favour, for every stream
// stdout, one JSON object a line:
//   {"t":"ready","loadMs":n}
//   {"t":"line","s":stream,"n":line,"text":"…","final":bool,"start":seconds,"duration":seconds,"ms":n}
//   {"t":"closed","s":stream}
//   {"t":"lost","s":stream,"reason":"…"}         it could not be started, or started afresh: nothing more comes of it
//   {"t":"error","reason":"…"}
//
// usage: lobby-speech <model folder> <model arch number> [keyterm boost]
//        lobby-speech speak <voice folder> [liveliness]        text into speech instead: see speak.cpp
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <map>
#include <string>
#include <vector>

#include "moonshine-c-api.h"

static const int RATE = 16000;
static const double EVERY = 0.5;            // seconds of new audio before the words so far are worked out again
static const double RECYCLE_AFTER = 300;    // a stream's history is let go after this much audio, between lines
static const uint32_t MAX_FRAME = 4u << 20;

struct Stream {
  int32_t handle = -1;
  double fed = 0;          // seconds given to this handle
  double offset = 0;       // seconds given to earlier handles of the same stream
  double pending = 0;      // seconds since the last pass
  double lastPass = 0;     // how long the last pass took, in seconds
  uint64_t done = 0;       // lines of this handle already sent as final
  uint64_t base = 0;       // lines sent by earlier handles, so line numbers never repeat
};

static int32_t transcriber = -1;
static std::map<uint32_t, Stream> streams;

static std::string quoted(const char *s) {
  std::string out = "\"";
  for (const unsigned char *p = reinterpret_cast<const unsigned char *>(s ? s : ""); *p; ++p) {
    if (*p == '"' || *p == '\\') { out += '\\'; out += static_cast<char>(*p); }
    else if (*p < 0x20) { char buf[8]; snprintf(buf, sizeof buf, "\\u%04x", *p); out += buf; }
    else out += static_cast<char>(*p);
  }
  return out + "\"";
}

static void fail(const std::string &reason) {
  printf("{\"t\":\"error\",\"reason\":%s}\n", quoted(reason.c_str()).c_str());
  fflush(stdout);
}

static void lost(uint32_t number, int32_t err) {
  printf("{\"t\":\"lost\",\"s\":%u,\"reason\":%s}\n", number, quoted(moonshine_error_to_string(err)).c_str());
  fflush(stdout);
}

static bool begin(uint32_t number, Stream &s) {
  s.handle = moonshine_create_stream(transcriber, 0);
  if (s.handle < 0) { lost(number, s.handle); return false; }
  int32_t err = moonshine_start_stream(transcriber, s.handle);
  if (err != 0) { moonshine_free_stream(transcriber, s.handle); lost(number, err); return false; }
  s.fed = 0; s.pending = 0; s.done = 0;
  return true;
}

// One pass over a stream's audio: sends each line whose words changed, and each line that just finished.
// Returns whether a line is still being said.
static bool pass(uint32_t number, Stream &s) {
  auto t0 = std::chrono::steady_clock::now();
  transcript_t *out = nullptr;
  int32_t err = moonshine_transcribe_stream(transcriber, s.handle, 0, &out);
  s.lastPass = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
  s.pending = 0;
  if (err != 0 || out == nullptr) { if (err != 0) fail(moonshine_error_to_string(err)); return false; }
  bool open = false;
  for (uint64_t i = s.done; i < out->line_count; ++i) {
    const transcript_line_t &line = out->lines[i];
    const bool final = line.is_complete != 0;
    if (!final) open = true;
    if (final || line.has_text_changed || line.is_new) {
      printf("{\"t\":\"line\",\"s\":%u,\"n\":%llu,\"text\":%s,\"final\":%s,\"start\":%.2f,\"duration\":%.2f,\"ms\":%u}\n", number,
             static_cast<unsigned long long>(s.base + i), quoted(line.text).c_str(), final ? "true" : "false",
             s.offset + line.start_time, line.duration, line.last_transcription_latency_ms);
    }
    if (final && i == s.done) s.done = i + 1;
  }
  fflush(stdout);
  return open;
}

static bool readAll(void *into, size_t size) {
  return size == 0 || fread(into, 1, size, stdin) == size;
}

int speak(int argc, char **argv);

int main(int argc, char **argv) {
  if (argc > 1 && strcmp(argv[1], "speak") == 0) return speak(argc, argv);
  if (argc < 3) { fail("usage: lobby-speech <model folder> <model arch number> [keyterm boost]"); return 2; }
  auto t0 = std::chrono::steady_clock::now();
  const char *boost = argc > 3 ? argv[3] : "3";
  moonshine_option_t options[] = {{"keyterm_boost", boost}};
  transcriber = moonshine_load_transcriber_from_files(argv[1], static_cast<uint32_t>(atoi(argv[2])), options, 1, MOONSHINE_HEADER_VERSION);
  if (transcriber < 0) { fail(std::string("The speech model did not load: ") + moonshine_error_to_string(transcriber)); return 1; }
  printf("{\"t\":\"ready\",\"loadMs\":%lld}\n", static_cast<long long>(std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t0).count()));
  fflush(stdout);

  std::vector<char> body;
  for (;;) {
    unsigned char head[5];
    if (!readAll(head, 5)) break;
    uint32_t size;
    memcpy(&size, head + 1, 4);
    if (size > MAX_FRAME) { fail("A frame was too large."); break; }
    body.resize(size);
    if (!readAll(body.data(), size)) break;
    const char kind = static_cast<char>(head[0]);

    if (kind == 'T') {
      const std::string terms(body.data(), size);
      int32_t err = moonshine_transcriber_set_keyterms(transcriber, terms.c_str());
      if (err != 0) fail(moonshine_error_to_string(err));
      continue;
    }
    if (size < 4) continue;
    uint32_t number;
    memcpy(&number, body.data(), 4);

    if (kind == 'O') {
      if (streams.count(number)) continue;
      Stream s;
      if (begin(number, s)) streams[number] = s;
    } else if (kind == 'A') {
      auto it = streams.find(number);
      if (it == streams.end()) continue;
      Stream &s = it->second;
      const uint64_t count = (size - 4) / sizeof(float);
      if (count == 0) continue;
      // The samples are copied out so they are aligned as floats.
      std::vector<float> samples(count);
      memcpy(samples.data(), body.data() + 4, count * sizeof(float));
      int32_t err = moonshine_transcribe_add_audio_to_stream(transcriber, s.handle, samples.data(), count, RATE, 0);
      if (err != 0) { fail(moonshine_error_to_string(err)); continue; }
      const double seconds = static_cast<double>(count) / RATE;
      s.fed += seconds; s.pending += seconds;
      // A pass has to cover at least as much audio as the last one took, so a slow machine falls behind by less.
      if (s.pending >= EVERY && s.pending >= s.lastPass) {
        const bool open = pass(number, s);
        if (!open && s.fed >= RECYCLE_AFTER) {
          moonshine_stop_stream(transcriber, s.handle);
          moonshine_free_stream(transcriber, s.handle);
          s.offset += s.fed; s.base += s.done;
          if (!begin(number, s)) streams.erase(it);
        }
      }
    } else if (kind == 'C') {
      auto it = streams.find(number);
      if (it == streams.end()) continue;
      Stream &s = it->second;
      moonshine_stop_stream(transcriber, s.handle);
      pass(number, s);
      moonshine_free_stream(transcriber, s.handle);
      streams.erase(it);
      printf("{\"t\":\"closed\",\"s\":%u}\n", number);
      fflush(stdout);
    }
  }
  moonshine_free_transcriber(transcriber);
  return 0;
}
