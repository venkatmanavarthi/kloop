// Entry point of the iOS and iPadOS app. Installs window.krackloop first, then starts the same
// page the desktop app runs. Module imports run in order, so the API is there before app.ts asks.
import "./api";
import "../renderer/app";
