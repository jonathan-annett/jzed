/** Instantiates one editor plugin with stand-ins for what it consumes */
export function instantiate(
    plugin: (options: any, imports: any, register: (err: unknown, services?: any) => void) => void,
    name: string,
    options: object = {},
    imports: object = {}
): Promise<any> {
    return new Promise((resolve, reject) => {
        plugin(options, imports, (err, services) => (err ? reject(err) : resolve(services[name])));
    });
}
