// Language servers in the interface: wiring a file's CodeEditor to its
// server (`useLsp`), the header badge, the rail's servers menu, a server's
// log tab, the definitions/references list, and back/forward through jumps.
//
//   const lsp = useLsp(path, text);       // in a file tab
//   <CodeEditor {...lsp} … />             // highlights, ⌘-hover, F12, ⇧F12, hover
//   <PaneHeader …><LspBadge path={path} /></PaneHeader>
//   <LspFloating relative={…} />          // once, in the shell: notices and the places list
//   setNavigationHost({ here, show })     // once: where the view is, and showing a spot
//   go_back / go_forward → goBack() / goForward()
//   go_to_definition / find_references (F12 / ⇧F12) → the editor's own, or look(kind, path, pos)
//   <ServersButton onViewLogs={(name, root) => openTab({ kind: "server_log", name, root })} />
//   server_log tab body → <ServerLogView name root />
import "./lsp.css";

export { useLsp, look, goToPlace, navigable, type LspEditorProps } from "./use-lsp";
export { useDiffLsp, type DiffLspProps, type DiffAt, type DiffHighlight } from "./use-diff-lsp";
export { LspBadge, ServersButton, ServerLogView, serversMenu, serverMenu, type ServersButtonProps } from "./components";
export { LspFloating, notice, showLocations, pointer } from "./floating";
export { jump, goBack, goForward, canGoBack, canGoForward, setNavigationHost, navigation, useNavigation, type Spot, type NavigationHost } from "./navigation";
export { lsp, serversStore, useServers, serverFor, type At, type Span, type Place, type Highlight, type LspSymbol, type Symbols, type ServerView, type Status } from "./ipc";
export { badge, statusLine, bytes, boltTint, type Badge, type StatusLine } from "./status";
