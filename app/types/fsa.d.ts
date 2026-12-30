/** Parts of the File System Access API that TypeScript's DOM library lacks */
interface FileSystemPermissionDescriptor {
    mode: "read" | "readwrite";
}

interface FileSystemHandle {
    queryPermission?(descriptor: FileSystemPermissionDescriptor): Promise<PermissionState>;
    requestPermission?(descriptor: FileSystemPermissionDescriptor): Promise<PermissionState>;
}

interface Window {
    showDirectoryPicker?(options?: { mode?: "read" | "readwrite"; id?: string }): Promise<FileSystemDirectoryHandle>;
}

interface DataTransferItem {
    getAsFileSystemHandle?(): Promise<FileSystemHandle | null>;
}
