# RESQ 3D

**How far can a rescue rover explore and still get home?** RESQ simulates a rover inside a damaged building. It discovers the floor plan one step at a time, marks survivors and explains when the battery budget forces it to turn back.

[Open the live simulator](https://ganes-git.github.io/resq-3d/) · [Download the standalone HTML](https://github.com/ganes-git/resq-3d/raw/refs/heads/main/docs/index.html) · [Read the planner](src/planner.js)

![The rover at the 13-unit turnaround. Green numbers mark two people, blue arrows trace the known path home and an orange exclamation mark identifies the rejected square.](assets/resq.png)

## Try the one-unit experiment

Select **11 units**, let the rover return, then repeat with **12 units** and **13 units**. The comparison table fills as each mission finishes. Only the starting battery changes.

| Starting charge | Furthest position | People located | Moves | Charge left |
| ---: | :---: | ---: | ---: | ---: |
| 11 | (5, 1) | 1 | 10 | 1 |
| 12 | (5, 1) | 1 | 10 | 2 |
| 13 | (6, 1) | 2 | 12 | 1 |

Why does 13 make a difference? At position (5, 1), the next step costs one unit, the return from that square costs six, and the rover must keep one in reserve. That adds up to eight. Starting with 12 leaves seven at this point. Starting with 13 leaves exactly eight. The rover can now reach (6, 1) and detect the second person at (7, 1).

Try **Around the Wall** to see why distance matters. At the turn, the entrance is three grid steps away if you ignore walls, but the shortest known walkable path takes eleven. Open **Decision details → Turn** to inspect the saved calculation.

## Controls

| Action | Control |
| --- | --- |
| Start, pause or resume | Run, Pause, Resume or Space |
| Advance one move while paused | Step or Right Arrow |
| Restore the starting state | Reset or R |
| Repeat the same configuration | Replay |
| Change speed | 1x or 3x (nominally 3 or 8 moves per second) |
| Inspect the map | Drag to orbit, scroll to zoom, Top view or Reset view |
| Test a new building | Enter a seed and charge, then select Run seed |
| Check the reserve rule | One Unit keeps the rover at the entrance |

Keyboard shortcuts work when focus is outside interactive controls. The dark hatched area is unexplored. A person is counted when detected, even if the rover never enters that square.

## How it works

The rover senses only adjacent squares to the north, east, south and west. Sensing is free. Each move costs one unit. A frontier is a known walkable square next to unexplored space.

The planner uses breadth-first search (BFS) because all moves cost the same. For each reachable frontier, it checks the following condition.

```text
steps to frontier + steps from frontier to home + 1 reserve ≤ current battery
```

The rover chooses the nearest affordable frontier. If none qualifies, it commits to returning home. A separate guard checks the proposed move before spending energy. The planner makes local decisions and does not guarantee the maximum possible number of discoveries.

| Component | Responsibility |
| --- | --- |
| [World](src/world.js) | Stores hidden terrain and provides limited sensor readings |
| [Planner](src/planner.js) | Searches known paths and ranks affordable frontiers |
| [Mission](src/mission.js) | Tracks discoveries, checks moves and records the return decision |
| [Controller](src/main.js) | Handles inputs, scheduling, replay and animation timing |
| [3D view](src/view.js) | Draws the public snapshot using Three.js and WebGL |
| [HTML](index.html) and [CSS](styles.css) | Present the scene, telemetry, controls and comparison table |

The 3D view interpolates between committed positions. Animation frames do not spend battery. The damaged walls, rubble and rover are built in code. The simulation models discovery on a static grid. It does not model physical extraction, sensor noise or real battery discharge.

## Run locally

Use a desktop browser with WebGL enabled. The standalone file contains the scripts, styles and Three.js library. Save it as an HTML file and open it directly. No installation, server or internet connection is needed for local playback.

For development, clone the repository and open the root **index.html** in Chrome.

```sh
git clone https://github.com/ganes-git/resq-3d.git
cd resq-3d
node tools/build-release.cjs
```

The build writes **release/RESQ_3D.html**, a backup and **docs/index.html**. GitHub Pages serves the **docs** directory on **main**. After changing the source, rebuild and commit the updated Pages file with the source changes.

## Verify the simulation

Open [tests/tests.html](tests/tests.html) locally for the browser test runner. The command-line checks use Node.js with built-in WebSocket support and an installed Chromium browser. The initial release was tested with Node.js 25.4 and Chrome on Windows. Set the RESQ_BROWSER environment variable to your browser executable if automatic detection fails. Run these checks sequentially.

```sh
node tools/build-release.cjs
node tools/verify.cjs bootstrap
node tools/verify.cjs engine
node tools/verify.cjs fuzz 1000
node tools/verify.cjs ui
node tools/verify.cjs judge
node tools/verify.cjs audit
node tools/verify.cjs release
node tools/scene-check.cjs
node tools/rehearse.cjs
```

The initial local run passed 28 engine tests, 120 paired-world checks, 1,000 randomized missions, 1,000 replays and 9 audit checks. The offline release check recorded zero external requests and zero browser errors. The hosted version requires a connection to fetch the initial HTML.

## Third-party code

Three.js 0.160.1 is bundled locally under its [MIT license](vendor/LICENSE). The build checks the vendor file digest before packaging.
