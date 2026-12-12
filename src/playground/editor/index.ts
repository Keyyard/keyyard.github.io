import type { ReactElement } from "react";
import { EditorPanel } from "./EditorPanel";
import type { EditorPanelProps } from "./EditorPanel";

export type { EditorPanelProps };
export { EditorPanel } from "./EditorPanel";
export { EditorScene } from "./EditorScene";
export type { EditorSceneProps } from "./EditorScene";
export { editor, history, subscribe, useEditorState } from "./editorStore";
export type { EditorState, ToolId } from "./editorStore";

export interface EditorProps {
  world: EditorPanelProps["world"];
  input: EditorPanelProps["input"];
  onExit: () => void;
}

/**
 * DOM overlay of the world editor (top bar + side panels).
 *
 * The App MUST also render `<EditorScene world={world} input={input} />`
 * INSIDE the R3F <Canvas> while the editor is active (fly camera, ghost,
 * marker gizmos), and must not run the game camera rig / physics meanwhile.
 */
export default function Editor(props: EditorProps): ReactElement {
  return EditorPanel(props);
}
