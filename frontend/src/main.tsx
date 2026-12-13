import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";

const scrollTimers = new WeakMap<Element, number>();
document.addEventListener(
  "scroll",
  (ev) => {
    const target = ev.target;
    if (!(target instanceof Element)) return;
    target.classList.add("is-scrolling");
    const prev = scrollTimers.get(target);
    if (prev !== undefined) window.clearTimeout(prev);
    const next = window.setTimeout(() => {
      target.classList.remove("is-scrolling");
      scrollTimers.delete(target);
    }, 750);
    scrollTimers.set(target, next);
  },
  { capture: true, passive: true }
);

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
