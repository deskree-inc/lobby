// The bare settings page: its name and a Close button. The real page, to the mockup, is Task 28.
interface SettingsApi { close(): void }

const settings = (window as unknown as { lobbySettings: SettingsApi }).lobbySettings;

document.querySelector<HTMLButtonElement>(".close")!.addEventListener("click", () => settings.close());

export {};
