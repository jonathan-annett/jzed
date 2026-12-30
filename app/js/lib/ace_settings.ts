/** Settings of ACE that hold for every editor and document. */

/** The parts of ACE's configuration used here. ACE is a classic script of the page. */
interface AceConfig {
    set(name: string, value: unknown): void;
    setDefaultValue(path: "editor" | "session" | "renderer", name: string, value: unknown): void;
}

/** To be called before the first editor or document is made. */
export function aceSettings(): void {
    const { config } = (globalThis as unknown as { ace: { config: AceConfig } }).ace;
    // ACE would start a worker for every open document, of any size, and let its
    // findings replace all others: js/checker/checker.ts starts them instead
    config.setDefaultValue("session", "useWorker", false);
    // If ACE started one all the same, then from its file, and not from a blob,
    // which the editor's policy refuses
    config.set("loadWorkerFromBlob", false);
    // Wrapped lines go on at the left edge, as they always have here. The
    // preference `indentWrappedLines` changes it (`setSessionConfiguration`)
    config.setDefaultValue("session", "indentedSoftWrap", false);
}
