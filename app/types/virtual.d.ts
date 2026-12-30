declare module "virtual:config-archive" {
    /** Address of the first configuration archive, or null where there is none (dev server). */
    const url: string | null;
    export default url;
}
