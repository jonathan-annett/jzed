/**
 * The screens shown before a folder project can be loaded: access has to be
 * allowed again, or the folder is gone. Everything is inserted as text.
 */
import { canOpenFolders, forgetFolder, getFolder, pickFolder, rememberFolder, type LocalFolder } from "./local_folders.ts";

/** A button of a screen */
export interface Choice {
    label: string;
    run(): void;
}

/** A full-window question with buttons; replaces the one that is shown */
export function showGate(message: string, choices: Choice[]): HTMLElement {
    document.getElementById("local-gate")?.remove();
    document.getElementById("wait-logo")?.remove();
    const gate = document.createElement("div");
    gate.id = "local-gate";
    gate.setAttribute("role", "dialog");
    const box = document.createElement("div");
    const text = document.createElement("p");
    text.textContent = message;
    box.appendChild(text);
    for (const choice of choices) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = choice.label;
        button.addEventListener("click", () => choice.run());
        box.appendChild(button);
    }
    gate.appendChild(box);
    document.body.appendChild(gate);
    return gate;
}

const toPicker: Choice = {
    label: "Back to projects",
    run: () => {
        location.href = "editor.html";
    }
};

/** The address that opens a folder project */
export function folderAddress(folder: LocalFolder): string {
    return "editor.html?url=" + encodeURIComponent("local:" + folder.id) + "&title=" + encodeURIComponent(folder.name);
}

async function chooseAgain(id: string | undefined, then: (folder: LocalFolder) => void): Promise<void> {
    try {
        then(await rememberFolder(await pickFolder(), id));
    } catch (error) {
        // Cancelling the picker changes nothing
        if ((error as Error).name !== "AbortError") {
            console.error("Could not choose a folder", error);
        }
    }
}

/**
 * Resolves with the folder of project `id` once it can be read and written.
 * Until then the screen says what is needed; leaving goes to another page, so
 * the promise may never settle. `forgotten` removes the project from history.
 */
export function openLocalFolder(id: string, forgotten: () => void): Promise<LocalFolder> {
    return new Promise((resolve) => {
        const done = (folder: LocalFolder) => {
            document.getElementById("local-gate")?.remove();
            resolve(folder);
        };

        const forget: Choice = {
            label: "Forget this folder",
            run: () => {
                void forgetFolder(id).then(() => {
                    forgotten();
                    toPicker.run();
                });
            }
        };

        async function check(): Promise<void> {
            if (!canOpenFolders()) {
                showGate(
                    "This browser cannot open folders on this device. Chrome and Edge can; Safari and Firefox do not " +
                        "offer the File System Access API.",
                    [toPicker]
                );
                return;
            }
            const folder = await getFolder(id);
            if (!folder) {
                showGate("This folder is not remembered in this browser.", [
                    {
                        label: "Choose a folder",
                        run: () =>
                            void chooseAgain(undefined, (chosen) => {
                                location.href = folderAddress(chosen);
                            })
                    },
                    toPicker
                ]);
                return;
            }
            const permission = (await folder.handle.queryPermission?.({ mode: "readwrite" })) ?? "granted";
            if (permission !== "granted") {
                return ask(folder, "Click to allow access to " + folder.name + ".");
            }
            try {
                await folder.handle.values()[Symbol.asyncIterator]().next();
            } catch (error) {
                if ((error as Error).name === "NotAllowedError") {
                    return ask(folder, "Click to allow access to " + folder.name + ".");
                }
                console.warn("Cannot read the folder", error);
                showGate(
                    folder.name + " cannot be opened. It may have been moved, renamed or deleted, or be on a drive " +
                        "that is not connected.",
                    [
                        { label: "Try again", run: () => void check() },
                        {
                            label: "Choose the folder again",
                            run: () => void chooseAgain(id, () => void check())
                        },
                        forget,
                        toPicker
                    ]
                );
                return;
            }
            done(folder);
        }

        function ask(folder: LocalFolder, message: string): void {
            showGate(message, [
                {
                    label: "Allow access to " + folder.name,
                    run: () => {
                        // Called directly: the browser requires the click
                        void folder.handle.requestPermission!({ mode: "readwrite" }).then(
                            (state) => {
                                if (state === "granted") {
                                    void check();
                                } else {
                                    ask(folder, "Access to " + folder.name + " was not allowed.");
                                }
                            },
                            (error: unknown) => {
                                console.warn("Could not ask for access", error);
                                ask(folder, "The browser could not ask for access to " + folder.name + ".");
                            }
                        );
                    }
                },
                forget,
                toPicker
            ]);
        }

        check().catch((error: unknown) => {
            console.error("Could not open the folder", error);
            showGate("The folder could not be opened: " + ((error as Error)?.message ?? String(error)), [
                { label: "Try again", run: () => void check() },
                toPicker
            ]);
        });
    });
}
