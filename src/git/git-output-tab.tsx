import type { Path } from "../ipc";
import { PaneHeader } from "../editor";
import { Button } from "../ui";
import { folderName } from "./changes-page";
import { copyText, useFailure } from "./store";

const time = (at: Date) => at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

/** What the last failed Git command in a folder printed. */
export function GitOutputTab({ root }: { root: Path }) {
  const failure = useFailure(root);
  return (
    <div className="git-tab">
      <PaneHeader icon="branch" path={`Git output — ${folderName(root)}`}>
        {failure && <span className="git-label">{`${failure.what} · ${time(failure.at)}`}</span>}
        <Button variant="ghost" size="xs" icon="copy" tooltip="Copy output" disabled={!failure} onClick={() => failure && copyText(failure.output)} />
      </PaneHeader>
      <div className="git-tab-body">
        {failure ? (
          <div className="git-output">
            {failure.output.split("\n").map((line, i) => (
              <div key={i} className="git-output-line">
                {line}
              </div>
            ))}
          </div>
        ) : (
          <div className="git-output-none">Nothing has gone wrong here.</div>
        )}
      </div>
    </div>
  );
}
