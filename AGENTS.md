# Simulation invariants

- Keep the standalone release runnable via file://. No runtime network requests after loading the document.
- Neither the renderer nor the planner may read hidden world data.
- Charge one battery unit per move. Scan only orthogonal neighbours at distance one.
- Every committed move must preserve a known route home with one unit reserved.
- Keep tests independent of planner logic. Record verified changes in STATUS.md.
- Rebuild docs/index.html with node tools/build-release.cjs before publishing.
