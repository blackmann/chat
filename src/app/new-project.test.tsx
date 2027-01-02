// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ open: vi.fn(), addProject: vi.fn(), selectProject: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mocks.open }));
vi.mock("../ipc", async (actual) => ({ ...(await actual<typeof import("../ipc")>()), ipc: { addProject: mocks.addProject } }));
vi.mock("./workspace", () => ({ selectProject: mocks.selectProject, focusComposer: () => {} }));
vi.mock("./env", () => ({ home: "/home/me" }));
vi.mock("./tabs", () => ({ folderName: (p: string) => p.split("/").pop(), tilde: (p: string) => p }));

import { chrome, setChrome } from "./chrome-state";
import { NewProject } from "./new-project";

test("the popover outlives the folder picker taking the window's focus, and adds what was picked", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const plus = document.body.appendChild(document.createElement("button"));
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(<NewProject anchor={{ current: plus }} />));
  await act(async () => setChrome({ newProject: true }));
  const press = (label: string) =>
    act(async () => [...document.querySelectorAll<HTMLButtonElement>(".new-project button")].find((b) => b.textContent?.includes(label))!.click());

  mocks.open.mockImplementation(async () => {
    window.dispatchEvent(new Event("blur"));
    return ["/code/app"];
  });
  await press("Add folder");
  expect(chrome.get().newProject, "still open").toBe(true);
  expect(document.querySelector<HTMLInputElement>(".new-project input")!.value, "named after its first folder").toBe("app");

  mocks.addProject.mockResolvedValue(7);
  await press("Add project");
  expect(mocks.addProject).toHaveBeenCalledWith(["/code/app"], undefined);
  expect(mocks.selectProject).toHaveBeenCalledWith(7);

  // With no picker up, losing focus still closes it.
  await act(async () => setChrome({ newProject: true }));
  await act(async () => void window.dispatchEvent(new Event("blur")));
  expect(chrome.get().newProject).toBe(false);
  await act(async () => root.unmount());
});
