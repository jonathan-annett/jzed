/**
 * Globals that the editor page really has, for type-checked JavaScript. Keep
 * this to what checked files need, and never use it to add new globals.
 */
import type { ZedApp } from "./services";

declare global {
    /** Assigned by `boot.js` after all plugins are set up. */
    var zed: ZedApp;

    interface Window {
        /** Filled by the static filesystem; see `StaticFsOptions.readOnlyFn`. */
        readOnlyFiles?: Record<string, boolean>;
    }

    /** The parts of Underscore used by type-checked files. */
    var _: {
        each<T>(map: Record<string, T>, iterator: (value: T, key: string) => void): void;
    };
}
