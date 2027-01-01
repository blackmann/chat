// The phone button on the rail's foot and its popover (the GPUI app's
// remote.rs): remote access on or off, the paired devices, connected
// (direct or relayed) or when last seen, and pairing a new one: a QR code to
// scan, valid five minutes, then the six digits both sides show, to accept or
// reject. A phone asking to pair opens it.
import { useEffect, useRef, useState } from "react";
import { Button, Icon, Popover, Switch, Tooltip } from "../ui";
import { ago, remote, useRemote, type DeviceView, type PairingView } from "./state";
import "./remote.css";

export { useRemote, remoteStore, type RemoteView } from "./state";

export interface RemoteButtonProps {
  /** Its place in the rail's pill of buttons, as `.rail-button[data-cap]` takes it. */
  cap?: "top" | "middle" | "bottom" | "only";
}

export function RemoteButton({ cap = "top" }: RemoteButtonProps) {
  const view = useRemote();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const asking = !!view.pairing?.request;
  // A phone holding the code opens the popover to compare it.
  useEffect(() => {
    if (asking) setOpen(true);
  }, [asking]);
  const close = () => {
    setOpen(false);
    remote.cancelPairing(false).catch(() => {});
  };
  const lit = open || view.connected > 0;
  return (
    <>
      <Tooltip content="Remote devices" side="right" disabled={open}>
        <button
          ref={button}
          type="button"
          className="rail-button remote-button"
          data-cap={cap}
          data-lit={lit || undefined}
          aria-pressed={open}
          onClick={() => (open ? close() : setOpen(true))}
        >
          <Icon name="smartphone" size={15} />
          {view.connected > 0 && <span className="rail-count remote-count">{view.connected}</span>}
        </button>
      </Tooltip>
      <Popover open={open} anchor={button.current} onClose={close} side="right" align="end" gap={8} className="remote-popover">
        <RemotePanel />
      </Popover>
    </>
  );
}

/** The popover's contents: the switch, then pairing or the devices. */
export function RemotePanel() {
  const view = useRemote();
  return (
    <div className="remote-panel" data-testid="remote-popover">
      <div className="remote-head">
        <span className="remote-title">Remote access</span>
        <Switch checked={view.enabled} aria-label="Remote access" onChange={(on) => remote.setEnabled(on).catch(() => {})} />
      </div>
      {view.error && <div className="remote-error">{view.error}</div>}
      {view.pairing ? (
        <Pairing pairing={view.pairing} />
      ) : view.pair_when_ready ? (
        <div className="remote-note">Getting ready to pair…</div>
      ) : (
        <Devices devices={view.devices} enabled={view.enabled} computer={view.computer} />
      )}
    </div>
  );
}

function Devices({ devices, enabled, computer }: { devices: DeviceView[]; enabled: boolean; computer: string }) {
  // "Last seen" moves on while it's open.
  const [, redraw] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => redraw((n) => n + 1), 30_000);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className="remote-devices">
      {!enabled && <div className="remote-off">Off. Paired phones can't reach this {computer} until you turn it on.</div>}
      {devices.map((d) => (
        <div key={d.id} className="remote-device">
          <Icon name="smartphone" size={14} className="remote-device-icon" />
          <div className="remote-device-text">
            <div className="remote-device-name">{d.name}</div>
            <div className="remote-device-status">
              {d.connected && <span className="remote-dot" />}
              {d.connected ? `Connected · ${d.direct ? "direct" : "relayed"}` : d.last_seen ? `Last seen ${ago(d.last_seen)}` : "Never connected"}
            </div>
          </div>
          <Button variant="ghost" size="xs" className="remote-remove" onClick={() => remote.removeDevice(d.id).catch(() => {})}>
            Remove
          </Button>
        </div>
      ))}
      {devices.length === 0 && <div className="remote-empty">No phones paired yet.</div>}
      <div className="remote-rule" />
      <button type="button" className="remote-pair" onClick={() => remote.pair().catch(() => {})}>
        <Icon name="plus" size={14} />
        Pair device…
      </button>
      <div className="remote-foot">Paired devices can run agents on this {computer}.</div>
    </div>
  );
}

function Pairing({ pairing }: { pairing: PairingView }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (pairing.request) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [pairing.request]);
  if (pairing.request) {
    const { name, code } = pairing.request;
    return (
      <div className="remote-pairing">
        <div className="remote-title">“{name}” wants to pair</div>
        <div className="remote-hint">Accept only if your phone shows the same code.</div>
        <div className="remote-code">{`${code.slice(0, 3)} ${code.slice(3)}`}</div>
        <div className="remote-actions">
          <Button size="sm" onClick={() => remote.answerPairing(false).catch(() => {})}>
            Reject
          </Button>
          <Button size="sm" variant="primary" onClick={() => remote.answerPairing(true).catch(() => {})}>
            Accept
          </Button>
        </div>
      </div>
    );
  }
  const left = Math.max(0, Math.floor((pairing.expires_at - now) / 1000));
  return (
    <div className="remote-pairing">
      <div className="remote-title">Scan with Chat on your phone</div>
      <div className="remote-qr" dangerouslySetInnerHTML={{ __html: pairing.qr }} />
      <div className="remote-hint">Then check the code on your phone matches here.</div>
      <div className="remote-expiry">
        Expires in {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")} ·{" "}
        <button type="button" className="remote-link" onClick={() => remote.cancelPairing(true).catch(() => {})}>
          Cancel
        </button>
      </div>
    </div>
  );
}
