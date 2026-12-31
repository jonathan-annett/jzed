function protocolIcon(url) {
    var protocol = url.split(":")[0];
    switch (protocol) {
        case "manual":
            return "img/manual.png";
        case "config":
            return "img/config.png";
        case "nwconfig":
            return "img/config.png";
        // The picker's entry for a repository on GitHub
        case "github":
            return "img/github.png";
        case "zedrem":
            return "img/remote.png";
        case "http":
            return "img/zedd.png";
        case "https":
            return "img/zedd.png";
        case "zedd":
            return "img/zedd.png";
        default:
            return "img/project.png";
    }
}

export default {
    protocolIcon: protocolIcon
};
