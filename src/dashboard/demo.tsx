// Demos for #prefs, #dashboard, #usage and #missions: the real backend in
// the app, or made-up data in a plain browser (or with ?mock). ?theme=dark
// or light pins the scheme; #missions takes ?phase=offered|showing|waiting|
// recall|missed|solved to show the card in that state.
import { useState } from "react";
import { Overlays } from "../ui";
import { MissionCard, MissionsButton } from "../missions/missions";
import type { Mission, Phase } from "../missions/pin";
import { Preferences } from "../prefs/preferences";
import { LimitBattery, UsagePopover } from "../usage/usage";
import { Dashboard } from "./dashboard";

const params = new URLSearchParams(location.search);
const mocked = !("__TAURI_INTERNALS__" in window) || params.has("mock");
if (params.get("theme")) document.documentElement.dataset.theme = params.get("theme")!;

function demoMission(): Mission | null {
  const now = Date.now();
  const kind = params.get("phase") ?? "offered";
  const phase: Phase =
    kind === "showing"
      ? { kind: "showing", since: now - 2000, until: now + 60_000 }
      : kind === "waiting"
        ? { kind: "waiting", turns_left: 3 }
        : kind === "recall"
          ? { kind: "recall", tries: 0 }
          : kind === "missed"
            ? { kind: "done", solved: false }
            : kind === "solved"
              ? { kind: "done", solved: true }
              : { kind: "offered" };
  return { id: 7, pin: "27481", phase, wait_turns: 3, guess: kind === "missed" ? "27391" : kind === "solved" ? "27481" : null, created_at: now, ended_at: null };
}

export const ready: Promise<void> = mocked ? import("./demo-mock").then((m) => m.install(demoMission())) : Promise.resolve();

export function FeaturesDemo({ which }: { which: "prefs" | "dashboard" | "usage" | "missions" }) {
  if (which === "prefs") return <Preferences />;
  return (
    <div className="features-demo" style={{ position: "fixed", inset: 0, display: "flex", background: "var(--chrome)" }}>
      {which === "dashboard" && (
        <div style={{ flex: 1, display: "flex", margin: "48px 6px 6px 52px", borderRadius: 16, background: "var(--background)", overflow: "hidden" }}>
          <Dashboard openThread={(row) => console.log("open thread", row)} />
        </div>
      )}
      {which === "usage" && <UsageDemo />}
      {which === "missions" && <MissionsDemo />}
      <Overlays />
    </div>
  );
}

function UsageDemo() {
  const [now] = useState(() => Date.now() / 1000);
  return (
    <div style={{ display: "flex", gap: 40, padding: 40, alignItems: "flex-end" }}>
      <LimitBattery agent={0} />
      <UsagePopoverFixture now={now} />
    </div>
  );
}

function UsagePopoverFixture({ now }: { now: number }) {
  const hour = 3600;
  return (
    <div style={{ display: "flex", gap: 24, alignItems: "flex-end" }}>
      <UsagePopover
        now={now}
        five={{ window: "five_hour", status: "allowed", used: 42, resets_at: Math.floor(now + 2.2 * hour), short_name: "5h", long_name: "5-hour limit" }}
        week={{ window: "seven_day", status: "warning", used: 71, resets_at: Math.floor(now + 2.6 * 24 * hour), short_name: "Week", long_name: "Weekly limit" }}
      />
      <UsagePopover now={now} five={{ window: "five_hour", status: "rejected", used: 100, resets_at: Math.floor(now + 0.5 * hour), short_name: "5h", long_name: "5-hour limit" }} week={null} />
    </div>
  );
}

function MissionsDemo() {
  const mission = demoMission();
  return (
    <div style={{ display: "flex", gap: 40, padding: 40, alignItems: "flex-end" }}>
      <MissionsButton />
      {mission && <MissionCard mission={mission} streak={3} onClose={() => {}} />}
    </div>
  );
}
