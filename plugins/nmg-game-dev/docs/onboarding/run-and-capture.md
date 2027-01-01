# Run the game, smoke-test it, and capture screenshots

Three commands run your Godot game without an editor: a launch-option set that reads the same on
desktop and web, a headless smoke run that fails on runtime errors, and a screenshot of the running
game. Claude uses them to start the game at a chosen state, catch errors before a ship, and review
how finalized assets look under the game's own lighting and materials. Onboarding registers the
`NmgLaunch` autoload that all three rely on (`game/project.godot`, `[autoload]`).

## Launch options

`NmgLaunch` is an autoload in the `nmg_game_dev` add-on. It reads the same option names on both
platforms:

| Platform | How the options arrive | Example |
|---|---|---|
| Desktop | After `--` on the command line | `godot --path game -- --hour=12 --at=Forest` |
| Web | In the URL hash | `https://example.com/game/#hour=12&at=Forest` |

A bare flag, such as `--nmg-autoplay` or `#nmg-autoplay`, reads `"true"`. An option that was not
given returns the default you pass. When a name appears in both the command line and the hash, the
hash wins.

Game code reads the options through the autoload:

```gdscript
var at: String = NmgLaunch.get_option("at", "Town")
var hour: int = int(NmgLaunch.get_option("hour", "12"))
if NmgLaunch.has_option("at"):
	pass  # the player asked for a specific place
```

Two more calls cover the test runs and the autoplay:

- `NmgLaunch.autoplay_requested` is a signal. With `--nmg-autoplay`, it fires once, on a frame
  after the main scene's `_ready`, so connecting it in the main scene's `_ready` is enough. Connect
  it to whatever your game does when a player takes over. Autoplay itself is the game's own
  behavior.
- `NmgLaunch.save_dir()` returns `user://nmg-test/` (created on demand) when the game runs with
  `--nmg-test-saves`, and `user://` otherwise. Save through it, so test runs never touch the
  player's saves.
- `--nmg-timeout=<seconds>` bounds a direct run in wall-clock time (positive integer or decimal,
  for example `30` or `2.5`; bare flags, non-numbers, zero, and negative values fail immediately
  with an error naming `--nmg-timeout` and the value and exit code `1`):

  ```
  godot --headless --path game <scene> -- --nmg-autoplay --nmg-test-saves --nmg-timeout=30
  ```

  The clock starts when `NmgLaunch` reads its options and ignores both `get_tree().paused` and
  `Engine.time_scale`. When the limit passes while frames are running, `NmgLaunch` logs
  `NmgLaunch: the run passed its --nmg-timeout limit of <seconds> s and was stopped` and runs its
  shutdown sequence with exit code `124` (including `about_to_quit(124)`). On desktop, a watchdog
  thread forces exit with the same error line and a non-zero exit code after a 1-second grace period
  if the main thread stops processing frames (skipping clean shutdown). It is separate from
  `--nmg-shot-after` (the shot's scene-tree timer) and from `NMG_GODOT_TIMEOUT_S` (the outer
  subprocess timeout); when `--nmg-timeout` and `--nmg-shot` are both present, whichever ends the
  run first wins.

## Smoke run

The smoke run starts the game headless for 600 frames with `--nmg-autoplay --nmg-test-saves`, then
checks the output:

```
uv run --project "${CLAUDE_PLUGIN_ROOT}" python -m nmg_game_dev.godot smoke [--frames N] [--project PATH]
```

A clean run prints `smoke passed (600 frames)` and exits 0. It fails with `smoke.runtime_error`
when the output has a `SCRIPT ERROR`, `Parse Error`, or `ERROR:` line, or when Godot exits non-zero.
It fails with `smoke.timeout` when the run does not finish in time. A failure prints up to the first
20 error lines and a `Remediation:` line, and exits 1. `--project` defaults to
`game/project.godot` under the consumer root.

`/ship` runs the same smoke run as a gate after the project tests and before the mobile budget gate
and any export. A failing smoke run stops the ship with `ship.smoke_failed`, and no export runs. See
[docs/skills/ship.md](../skills/ship.md).

## Screenshots

A screenshot runs the game in a window, saves the root viewport as a PNG, and quits:

```
uv run --project "${CLAUDE_PLUGIN_ROOT}" python -m nmg_game_dev.godot shot build/shots/forest.png --after 3 -- --at=Forest --hour=18
```

The game runs with your launch options after `--`, plus `--nmg-test-saves`, `--nmg-shot=<absolute
path>`, and `--nmg-shot-after=<seconds>`.

### Event-triggered screenshots

To capture brief gameplay moments instead of waiting for a fixed delay, pass one or more repeatable
`--on NAME` flags (or `--on any`):

```
uv run --project "${CLAUDE_PLUGIN_ROOT}" python -m nmg_game_dev.godot shot build/shots/ride.png --on rider_thrown --on impact_word --after 20 -- --at=Track
```

This adds `--nmg-shot-on=<comma-separated names>` (or `any`), which switches `--nmg-shot` into event
mode:

- Game code calls `NmgLaunch.request_shot(name)` (returns `true` if accepted, `false` if ignored).
  Outside a shot run or in timed mode, `request_shot()` is a no-op returning `false`.
- One selected name (or `any`, which accepts the first request with any name or none) saves to the
  `--nmg-shot` path. Several selected names save beside it as `<dir>/<stem>-<name>.png`.
- Repeated requests for an already-captured name and requests for unselected names are ignored.
- Without `--nmg-shot-on`, `--nmg-shot-after` is the capture delay. With `--nmg-shot-on`, it is the
  timeout waiting for every selected shot (exits 1 naming missing shots; no fallback image is taken,
  and PNGs already captured stay on disk).
- `NmgLaunch` does not pause the tree before capture. The saved frame is the first one drawn after
  the request (`RenderingServer.frame_post_draw`). The timer uses Godot's `create_timer` defaults,
  so it keeps counting while the tree is paused and follows `Engine.time_scale`.

On success the command prints JSON with `path`, `width`, `height`, and `exit_warnings` for timed
mode, one selected name, or `any`, or `{"shots": [{"name", "path", "width", "height"}, ...],
"exit_warnings"}` when several names are selected, and exits 0. `exit_warnings` lists any Godot
stdout or stderr lines containing `"leaked at exit"` or `"still in use at exit"` (empty list when
clean); a leak warning never fails the shot. `--after` defaults to 3 seconds, and the process is
bounded by `after` plus 60 seconds. A relative path resolves against the consumer root. The window
needs a display, so run this on a machine with a desktop session, not a headless CI host.

Before quitting a shot run (exit code `0` after saved PNG(s), or `1` after a failed save or
timeout), `NmgLaunch` runs this shutdown sequence in order:

1. Emit `NmgLaunch.about_to_quit(exit_code)` once.
2. Propagate `NOTIFICATION_WM_CLOSE_REQUEST` through the scene tree.
3. Release the captured screenshot image held by `NmgLaunch`.
4. Free the current scene (running every node's `_exit_tree`).
5. Wait for at least one processed frame (works while paused).
6. Quit through a deferred `get_tree().quit(exit_code)`, even if `auto_accept_quit` is off.

Cleanup done in an `about_to_quit` handler must finish without awaiting past the next frame. Runs
without `--nmg-shot` never run this shutdown sequence.

The finalize MCP server exposes the same capture as the `game_screenshot` tool. It takes `path`,
`after` (0 to 60 seconds, default 3), `options` (a list of launch options such as
`["--at=Forest", "--hour=18"]`), and optional `on` (a list of shot names or `["any"]`), and returns
`{"path", "width", "height", "exit_warnings"}` (or `{"shots": [...], "exit_warnings"}` for several
names). See [docs/mcp/finalize.md](../mcp/finalize.md#game_screenshot-251).

## Pre-ship visual verification (`verify_visuals`)

Blender Cycles showcase renders can hide Godot 4 Forward+ defects such as flat chalky metallic
washout (from bright lower-hemisphere sky reflections) and cutscene camera framing/photobombing
after actors spawn. Run `verify-visuals` against a JSON shot manifest using the existing
`NmgLaunch` autoload (no live Godot editor bridge):

### 1. Trigger cutscene shots after actors settle

In your cutscene controller or verification scene, wait for physics/actors to settle before calling
`NmgLaunch.request_shot("<cam_name>")`:

```gdscript
func _ready() -> void:
	if not NmgLaunch.has_option("verify-cam"):
		return
	var cam_name: String = NmgLaunch.get_option("verify-cam")
	# Wait for actors, vehicles, and props to settle before capturing.
	for _frame: int in 10:
		await get_tree().physics_frame
	NmgLaunch.request_shot(cam_name)
```

### 2. Define a shot manifest (`shots.json`)

```json
{
  "shots": [
    {
      "name": "cam_garage_settled",
      "path": "build/shots/cam_garage_settled.png",
      "after": 15,
      "on": ["cam_garage_settled"],
      "options": ["--scene=cutscene_garage", "--verify-cam=cam_garage_settled"]
    },
    {
      "name": "hero_lowboy_asphalt",
      "path": "build/shots/hero_lowboy_asphalt.png",
      "after": 5,
      "options": ["--at=MainStreet", "--hero=Lowboy", "--hour=14"]
    }
  ]
}
```

### 3. Run the manifest and inspect PNGs + `exit_warnings`

```bash
uv run --project "${CLAUDE_PLUGIN_ROOT}" python -m nmg_game_dev.godot verify-visuals shots.json [--project path/to/game/project.godot]
```

Like `shot`, `verify-visuals` launches Godot with a display (`headless=False`), so run it on a
machine with a desktop session (not headless CI). Or call
`verify_visuals(project_dir, [VisualShotSpec(...)])` from Python (accepts an injectable
`GodotRunner` for offline tests). Each entry runs through `take_shot` / `NmgLaunch`, writes its PNG,
and aggregates `shots` and `exit_warnings` (verify `exit_warnings` is `[]` for zero leaked
resources at exit). Inspect every captured PNG before shipping; if mirror-white metallic parts look
chalky white in Godot Forward+, address the `pbr.mirror_metallic_washout` advisory warning from
`bake_core` (lower Base Color to `0.75–0.85`, raise Roughness to `>= 0.18`, or add local
`ReflectionProbe` / SSR).

## Failures

| Code | Meaning | Remediation |
|---|---|---|
| `smoke.runtime_error` | The smoke run printed an error line or exited non-zero | Fix the first error line, then rerun |
| `smoke.timeout` | The smoke run did not finish in time | Make sure the main scene quits after its frames and does not hang, or raise `NMG_GODOT_TIMEOUT_S` |
| `shot.no_image` | The game exited without writing the PNG (timed mode) | Check that the game starts in a window and that `NmgLaunch` is registered. The message carries the last output lines |
| `shot.not_requested` | One or more named shots in `on` were never captured | Check that the game calls `NmgLaunch.request_shot("<name>")` with that exact name, or raise `after` |
| `shot.invalid_on` | A shot name is empty, has invalid characters, or mixes `any` with other names | Pass names matching `[A-Za-z0-9_-]+`, or `any` alone |
| `shot.invalid_path` | The path is a folder, or its folder cannot be written to | Pass a `.png` file path in a folder you can write to |
| `shot.invalid_after` | `after` is negative (CLI) or outside 0 to 60 seconds (tool) | Pass a shorter or non-negative delay |
| `godot.not_found` | No Godot binary | Install Godot 4 or set `GODOT_BIN` |
| `godot.project_missing` | No `project.godot` at the expected path | Run `/onboard-consumer`, or pass `--project` |
| `--nmg-timeout` (exit `124`) | A direct run exceeded its wall-clock `--nmg-timeout` limit | Check why the scene did not quit (or raise `--nmg-timeout`). A blocked main thread exits non-zero via the desktop watchdog |
| `--nmg-timeout` (exit `1`) | Bare `--nmg-timeout` flag or non-positive / non-numeric value | Pass a positive number of seconds such as `--nmg-timeout=30` |

No screenshot runs during `/ship`, and the capture does not compare images against reference
renders. The gate that protects the add-on runs its own unit tests only, not the game.
