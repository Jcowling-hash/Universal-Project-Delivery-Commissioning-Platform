import { useEffect, useState } from "react";

interface ModuleDescriptor {
  key: string;
  displayName: string;
}

/** Shell only: navigation is driven by the modules the API reports, not hardcoded. */
export function App() {
  const [modules, setModules] = useState<ModuleDescriptor[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/modules")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((data: ModuleDescriptor[]) => setModules(data))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  return (
    <main>
      <h1>Project Delivery Platform</h1>
      {error && <p role="alert">API unavailable: {error}</p>}
      <ul>
        {modules?.map((m) => (
          <li key={m.key}>{m.displayName}</li>
        ))}
      </ul>
    </main>
  );
}
