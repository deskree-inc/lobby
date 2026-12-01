import { useEffect, useState } from "react";

interface SkeletonEvent {
  hookEventName: string;
  sessionId: string;
}

declare global {
  interface Window {
    lobbySkeleton: { onEvent(listener: (e: SkeletonEvent) => void): () => void };
  }
}

export default function App() {
  const [events, setEvents] = useState<SkeletonEvent[]>([]);

  // The cleanup unsubscribes, so StrictMode's second mount does not list each event twice.
  useEffect(() => {
    const unsubscribe = window.lobbySkeleton.onEvent((e) => setEvents((list) => [...list, e]));
    return unsubscribe;
  }, []);

  return (
    <main>
      <section aria-labelledby="needs-you-title">
        <h2 id="needs-you-title">Needs you</h2>
        {events.length === 0 ? (
          <p>Nothing needs you right now.</p>
        ) : (
          <ul>
            {events.map((e, i) => (
              <li key={i}>{`${e.hookEventName} ${e.sessionId}`}</li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="microapps-title">
        <h2 id="microapps-title">Microapps</h2>
        <p>No microapps yet.</p>
      </section>
    </main>
  );
}
