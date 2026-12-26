// The plugin's page. Its styles come after those of the desktop app, whose components it shares.
import "../shim/uuid";
import "../../src/App.css";
import "../../src/sync.css";
import "../../src/projects.css";
import "../../src/calendar-manager.css";
import React from "react";
import ReactDOM from "react-dom/client";
import { AppBoundary } from "../../src/AppBoundary";
import { initRegion } from "../../src/lib/regional";
import { addMessages, setLocale } from "../../src/locale";
import { enableForms } from "../shim/forms";
import { App } from "./App";
import messages from "./messages.json";
import { applyMode } from "./theme";
import "./theme.css";
import "./pages.css";

addMessages(messages);
enableForms(document);
initRegion();
setLocale("system");
applyMode("system");
// Without this, WebView2 shows its own menu with Print and Share
document.addEventListener("contextmenu", event => {
  if (event.target instanceof Element && event.target.closest("textarea, input")) return;
  event.preventDefault();
});
document.addEventListener("keydown", event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "p") event.preventDefault();
}, true);

ReactDOM.createRoot(document.getElementById("root")!).render(<React.StrictMode><AppBoundary><App /></AppBoundary></React.StrictMode>);
