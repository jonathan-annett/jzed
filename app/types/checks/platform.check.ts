/**
 * Compile-time proof that the web platform factories match the platform
 * contracts (member names and inferred return values; parameters of the
 * JavaScript are `any`). Never imported by the application.
 */
import createBackground from "../../js/background.web.js";
import createHistory from "../../js/history.web.js";
import createLocalStore from "../../js/local_store.web.js";
import createWebServer from "../../js/webserver.web.js";
import createWindows from "../../js/windows.web.js";
import type {
    BackgroundService, HistoryService, LocalStoreService, WebServerService, WindowsService
} from "../platform";

createHistory() satisfies HistoryService;
createLocalStore() satisfies LocalStoreService;
createWebServer() satisfies WebServerService;
createBackground() satisfies Promise<BackgroundService>;
createWindows() satisfies Promise<WindowsService>;
