import React from "react";
import ReactDOM from "react-dom/client";
import "./styles.css";
import { currentLabel } from "./bridge/tauri";
import { RadialWindow } from "./windows/Radial";
import { PillWindow } from "./windows/Pill";
import { NotchWindow } from "./windows/Notch";
import { MainWindow } from "./windows/Main";

// One Vite build; each Tauri window renders its own UI based on its label.
const label = currentLabel();
document.body.classList.add(`${label}-window`);

const View = { radial: RadialWindow, pill: PillWindow, notch: NotchWindow, main: MainWindow }[label];

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <View />
  </React.StrictMode>,
);
