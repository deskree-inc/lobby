// The probe's helpers, which the test calls. Every peer connection is made with no ICE servers, so its only
// candidates are this machine's own. Each helper reports an outcome or the error's name; the offer and the
// candidates it gives back are for the test to carry to the far end, and are never recorded.
window.violations = [];
addEventListener("securitypolicyviolation", (e) => window.violations.push(`${e.effectiveDirective} ${e.blockedURI}`));

const failed = (e) => ({ ok: false, error: (e && e.name) || String(e) });
const within = (ms, promise) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject({ name: "Timeout" }), ms))]);

// Route a: a peer connection, an offer, and the offer set as its local description.
window.tryPeer = async () => {
  let pc;
  try {
    pc = new RTCPeerConnection({ iceServers: [] });
    await pc.setLocalDescription(await pc.createOffer());
    return { ok: true, signalingState: pc.signalingState };
  } catch (e) {
    return failed(e);
  } finally {
    pc?.close();
  }
};

// A video track drawn on a canvas, for a page that cannot get the camera.
const canvasStream = () => {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 48;
  const context = canvas.getContext("2d");
  let frame = 0;
  setInterval(() => {
    frame += 1;
    context.fillStyle = frame % 2 ? "#000" : "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
  }, 50);
  return canvas.captureStream(20);
};

let pc;
let channel;

// Routes b and c, first half: a peer connection that offers a data channel ("data") or a video track ("media"),
// the fake camera's when camera is true. Gives the offer and this side's candidates once gathering ends.
window.offer = async (route, camera) => {
  try {
    pc = new RTCPeerConnection({ iceServers: [] });
    channel = undefined;
    const candidates = [];
    const gathered = new Promise((resolve) => {
      pc.onicecandidate = (e) => (e.candidate ? candidates.push(e.candidate.toJSON()) : resolve());
    });
    if (route === "data") {
      channel = pc.createDataChannel("probe");
    } else {
      const stream = camera ? await navigator.mediaDevices.getUserMedia({ video: true }) : canvasStream();
      for (const track of stream.getVideoTracks()) pc.addTrack(track, stream);
    }
    const description = await pc.createOffer();
    await pc.setLocalDescription(description);
    await within(5000, gathered);
    return { ok: true, description: { type: description.type, sdp: description.sdp }, candidates };
  } catch (e) {
    return failed(e);
  }
};

// Routes b and c, second half: the far end's answer and candidates. A data channel sends one message once open;
// a media track waits for the connection.
window.finish = async (answer, candidates) => {
  try {
    await pc.setRemoteDescription(answer);
    for (const candidate of candidates) await pc.addIceCandidate(candidate);
    if (channel) {
      await within(10000, new Promise((resolve, reject) => {
        if (channel.readyState === "open") return resolve();
        channel.onopen = () => resolve();
        channel.onerror = (e) => reject(e.error ?? e);
      }));
      channel.send("probe");
      return { ok: true, channel: channel.readyState, connection: pc.connectionState };
    }
    await within(10000, new Promise((resolve, reject) => {
      const check = () => {
        if (pc.connectionState === "connected") resolve();
        if (pc.connectionState === "failed") reject({ name: "ConnectionFailed" });
      };
      pc.onconnectionstatechange = check;
      check();
    }));
    return { ok: true, connection: pc.connectionState };
  } catch (e) {
    return { ...failed(e), connection: pc?.connectionState ?? "none" };
  }
};

window.closePeer = () => {
  pc?.close();
  pc = undefined;
  channel = undefined;
};

// Route d: WebTransport to the given address, and how far it got in five seconds.
window.transport = async (url) => {
  if (typeof WebTransport !== "function") return { ok: false, error: "NoWebTransport" };
  let wt;
  try {
    wt = new WebTransport(url);
    wt.closed.catch(() => undefined);
    await within(5000, wt.ready);
    return { ok: true };
  } catch (e) {
    return { ...failed(e), ...(e && e.source ? { source: e.source } : {}) };
  } finally {
    try {
      wt?.close();
    } catch {
      // Already closed.
    }
  }
};

// The control: a plain fetch, its status or the error's name.
window.control = (url) => fetch(url, { cache: "no-store" }).then((r) => ({ ok: true, status: r.status }), failed);

// hold answers only once the test calls release(), so a page loaded for it stays loaded while the test drives it.
let release;
window.release = () => release?.();
document.modelContext.registerTool({
  name: "hold",
  description: "Keeps the page loaded until the test releases it.",
  inputSchema: { type: "object" },
  execute: () => new Promise((resolve) => {
    release = () => resolve({ released: true });
  }),
});

document.body.dataset.done = "yes";
