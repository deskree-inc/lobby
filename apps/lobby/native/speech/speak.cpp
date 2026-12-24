// lobby-speech speak: turns text into speech on this machine with Moonshine's Phonon voices, for Lobby's main process.
//
// Lobby starts one of these and talks to it over its pipes. Nothing here opens a socket, a speaker or a file other
// than the voice model's: the text is what Lobby writes to stdin, and the sound goes back on stdout for Lobby to hand
// to the page that asked, which plays it.
//
// stdin, framed as in speech.cpp: one letter, a 4-byte little-endian length, then that many bytes.
//   S  say number (uint32) + "voice\ntext", UTF-8    say this next, in that voice
//   H  nothing                                        stop: drop what is being said and what waits
// stdout, one JSON object a line:
//   {"t":"ready"}
//   {"t":"sound","id":say,"rate":24000,"pcm":"…"}    the next piece: 16-bit samples, one channel, base64
//   {"t":"said","id":say}                             that was all of it
//   {"t":"unsaid","id":say,"reason":"…"}              it was stopped, or could not be said
//
// usage: lobby-speech speak <voice folder> [liveliness, 0 to 1]
#include <atomic>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <deque>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "moonshine-c-api.h"

namespace {

struct Say { uint32_t id; std::string voice, text; };

std::mutex mutex;
std::condition_variable wake;
std::deque<Say> waiting;
std::atomic<bool> hush{false};
bool closed = false;

std::string quoted(const std::string &s) {
  std::string out = "\"";
  for (unsigned char c : s) {
    if (c == '"' || c == '\\') { out += '\\'; out += static_cast<char>(c); }
    else if (c < 0x20) { char buf[8]; snprintf(buf, sizeof buf, "\\u%04x", c); out += buf; }
    else out += static_cast<char>(c);
  }
  return out + "\"";
}

std::string base64(const std::vector<int16_t> &pcm) {
  static const char *abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const auto *p = reinterpret_cast<const unsigned char *>(pcm.data());
  size_t n = pcm.size() * 2;
  std::string out;
  out.reserve((n + 2) / 3 * 4);
  for (size_t i = 0; i < n; i += 3) {
    uint32_t v = p[i] << 16 | (i + 1 < n ? p[i + 1] << 8 : 0) | (i + 2 < n ? p[i + 2] : 0);
    out += abc[v >> 18]; out += abc[(v >> 12) & 63];
    out += i + 1 < n ? abc[(v >> 6) & 63] : '=';
    out += i + 2 < n ? abc[v & 63] : '=';
  }
  return out;
}

void unsaid(uint32_t id, const std::string &reason) {
  printf("{\"t\":\"unsaid\",\"id\":%u,\"reason\":%s}\n", id, quoted(reason).c_str());
  fflush(stdout);
}

// Reads Lobby's frames on a thread of its own, so a stop is heard while a sentence is being made.
void reader() {
  std::vector<char> body;
  for (;;) {
    unsigned char head[5];
    if (fread(head, 1, 5, stdin) != 5) break;
    uint32_t size = head[1] | head[2] << 8 | head[3] << 16 | static_cast<uint32_t>(head[4]) << 24;
    if (size > (1u << 20)) break;
    body.resize(size);
    if (size > 0 && fread(body.data(), 1, size, stdin) != size) break;
    std::lock_guard<std::mutex> lock(mutex);
    if (head[0] == 'H') {
      for (const Say &s : waiting) unsaid(s.id, "It was stopped.");
      waiting.clear();
      hush = true;
    } else if (head[0] == 'S' && size > 4) {
      uint32_t id;
      memcpy(&id, body.data(), 4);
      std::string rest(body.data() + 4, size - 4);
      size_t cut = rest.find('\n');
      if (cut != std::string::npos) waiting.push_back({id, rest.substr(0, cut), rest.substr(cut + 1)});
    }
    wake.notify_one();
  }
  std::lock_guard<std::mutex> lock(mutex);
  closed = true;
  wake.notify_one();
}

}  // namespace

int speak(int argc, char **argv) {
  if (argc < 3) { fprintf(stderr, "usage: lobby-speech speak <voice folder> [liveliness]\n"); return 2; }
  const std::string root = argv[2], lively = argc > 3 ? argv[3] : "0.3";
  int32_t voice = -1;
  std::string voiceName;
  printf("{\"t\":\"ready\"}\n");
  fflush(stdout);
  std::thread(reader).detach();

  for (;;) {
    Say say;
    {
      std::unique_lock<std::mutex> lock(mutex);
      wake.wait(lock, [] { return closed || !waiting.empty(); });
      if (waiting.empty()) break;
      say = waiting.front();
      waiting.pop_front();
      hush = false;
    }
    // One voice is held at a time: a say in another voice lets the last one go.
    if (voice < 0 || say.voice != voiceName) {
      if (voice >= 0) moonshine_free_tts_synthesizer(voice);
      const std::string name = "phonon_" + say.voice;
      moonshine_option_t options[] = {{"g2p_root", root.c_str()}, {"voice", name.c_str()}, {"phonon_temperature", lively.c_str()}};
      voice = moonshine_create_tts_synthesizer_from_files("en_us", nullptr, 0, options, 3, MOONSHINE_HEADER_VERSION);
      voiceName = say.voice;
      if (voice < 0) { unsaid(say.id, std::string("The voice did not load: ") + moonshine_error_to_string(voice)); continue; }
    }
    if (moonshine_tts_push_text(voice, say.text.c_str()) != MOONSHINE_ERROR_NONE || moonshine_tts_end_input(voice) != MOONSHINE_ERROR_NONE) {
      moonshine_tts_cancel(voice);
      unsaid(say.id, "The text could not be said.");
      continue;
    }
    bool whole = false;
    for (;;) {
      if (hush) { moonshine_tts_cancel(voice); break; }
      const tts_chunk_t *chunk = nullptr;
      int32_t status = moonshine_tts_next_chunk(voice, 0, &chunk);
      if (status == MOONSHINE_TTS_END_OF_STREAM) { whole = true; break; }
      if (status != MOONSHINE_ERROR_NONE || chunk == nullptr) { moonshine_tts_cancel(voice); break; }
      std::vector<int16_t> pcm(chunk->audio_data_count);
      for (uint64_t i = 0; i < chunk->audio_data_count; i++) {
        float v = chunk->audio_data[i];
        pcm[i] = static_cast<int16_t>((v > 1 ? 1 : v < -1 ? -1 : v) * 32767);
      }
      if (hush) { moonshine_tts_cancel(voice); break; }
      printf("{\"t\":\"sound\",\"id\":%u,\"rate\":%d,\"pcm\":\"%s\"}\n", say.id, chunk->sample_rate, base64(pcm).c_str());
      fflush(stdout);
    }
    if (whole) { printf("{\"t\":\"said\",\"id\":%u}\n", say.id); fflush(stdout); }
    else unsaid(say.id, hush ? "It was stopped." : "The text could not be said.");
  }
  if (voice >= 0) moonshine_free_tts_synthesizer(voice);
  return 0;
}
