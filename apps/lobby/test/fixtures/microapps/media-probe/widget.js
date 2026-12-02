// Asks for media with the given constraints and reports what came back: each track's kind and state, or the
// error's name. The stream is kept, so a later call can see its tracks.
window.ask = (constraints) => {
  try {
    return navigator.mediaDevices.getUserMedia(constraints).then(
      (stream) => {
        window.stream = stream;
        return { ok: true, tracks: stream.getTracks().map((t) => ({ kind: t.kind, readyState: t.readyState })) };
      },
      (e) => ({ ok: false, error: e.name }),
    );
  } catch (e) {
    return Promise.resolve({ ok: false, error: e.name });
  }
};

document.body.dataset.done = "yes";
