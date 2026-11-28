import React from "react";
import ReactDOM from "react-dom/client";
import "@/assets/main.css";
import { App } from "../popup/App";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <div className="sidepanel-slide">
      <App />
    </div>
  </React.StrictMode>,
);
