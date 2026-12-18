import React from "react";
import ReactDOM from "react-dom/client";
import "./styles.css";
import { currentLabel, isNoteLabel } from "./bridge/tauri";
import { RadialWindow } from "./windows/Radial";
import { PillWindow } from "./windows/Pill";
import { NotchWindow } from "./windows/Notch";
import { MainWindow } from "./windows/Main";
import { NoteWindow } from "./windows/Note";
import { CursorWindow } from "./windows/Cursor";

// One Vite build; each Tauri window renders its own UI based on its label (`note-<id>` for sticky notes).
const label = currentLabel();
const View = isNoteLabel(label) ? NoteWindow : { radial: RadialWindow, pill: PillWindow, notch: NotchWindow, main: MainWindow, cursor: CursorWindow }[label];
document.body.classList.add(isNoteLabel(label) ? "note-window" : `${label}-window`);

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <View />
  </React.StrictMode>,
);
