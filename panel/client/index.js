// dsh-control-panel — Node-side entry of the browser half (`index.js`, not a
// component file: the component itself lives in `client.js`).
//
// The browser bundle is `client.js`, and it has to be one file: the shell's
// module table resolves only platform seed words and package graph rows, so a
// bundle cannot `require("./index.js")`, and HMR reloads the single artifact.
// All rendering functions therefore live in `client.js`.
//
// This module is the entry the Node-side markup test and any tooling use: it
// re-exports the same `createCapabilities` / `mcpStateKey` / `serializeTree`
// definitions, so a test can build the component with a minimal `createElement`
// and serialise the tree without a browser. `createCapabilities(React)` is the
// seam that stands in for `require("react")` inside the bundle.
module.exports = require('./client.js');
