Extension sandbox
=================

Extension code runs in workers on another origin and reaches the editor only
through `require("zed/...")`:

    var session = require("zed/session");

    session.getText("/somefile").then(function(text) {
        // do something with the text
    });

The files here are the editor's side:

* `host.ts`: runs commands and answers calls. The security boundary.
* `frame_link.ts`: the hidden frame on the sandbox origin.
* `principal.ts`: whom a command acts for.
* `policy.ts`, `package_config.ts`, `validate.ts`: the rules, as pure functions.
* `consent.ts`: questions to the user.
* `zed/`: the methods of each `zed/*` module.

The other side is `app/sandbox/` (frame and worker) and `app/config/api/`
(what `require("zed/...")` returns). A new method needs a check for every
argument, a rule for restricted callers, a row in the table of
`docs/sandbox-isolation.md` and a test.
