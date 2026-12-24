# Riptide — interactive ocean study

A code-only three.js / WebGL ocean you can sail: no textures, models, images or audio files are
loaded. Sky, clouds, sun shafts, waves, weather, rain, lightning, thunder, seabed, the tall ship
and her sails are all generated at runtime.

## Run

```bash
npm install
npm run dev      # http://127.0.0.1:5200/
npm run build    # production bundle in dist/
```

`npm test` runs `tests/smoke.mjs` in headless Chrome against the dev server (start `npm run dev` first).

## Controls

| Action | Mouse / touch | Keyboard |
| --- | --- | --- |
| Sail forward / reverse | Drag the joystick up / down (touch screens) | `W` / `S` or `↑` / `↓` |
| Steer | Joystick left / right | `A` / `D` or `←` / `→` |
| Look from the deck / orbit the ship | Drag | — |
| Zoom | Scroll / pinch (all the way in = first person on deck) | — |
| Stir ripples | Shift + drag the water | `Shift + S` (same as Churn) |
| Churn the water | Churn button | `Shift + S` |
| Weather (Clear / Rain / Storm) | Conditions panel → Clear · Rain · Storm | `T` cycles |
| Mute / unmute weather sound | Sound button in Conditions panel | `M` |
| Trigger a lightning strike (any weather) | — | `L` |
| Recentre view (back to the 3D chase view) | — | `R` |
| Hide interface | Hide UI button | `H` |
| Fullscreen (phones / touch screens) | Fullscreen button beside Hide UI | — |

## Sailing the ship

The ship is a procedural tall ship (`src/ship.js`): hull, decks, masts, yards, rigging, footropes,
channels, anchors, a gilded figurehead, quarter galleries, lanterns, flag and sails are built from
code, and the hull rides the same swell the GPU draws — heave, pitch, roll and yaw all follow the
ocean surface sampled at the hull. The hull is painted with a procedural strake texture (tarred
wales, an ochre gun strake, a cream boot-top and a copper-sheathed bottom).

- **Throttle and steering.** `W`/`S` (or the joystick's up/down) set forward and reverse throttle;
  `A`/`D` steer. Steering authority grows with speed and reverses when backing up, and releasing
  the keys brakes the ship to a dead stop.
- **Sails answer the wind and the ship's motion.** Under way, the seven square sails slide up
  their masts, the gaff spanker and two jibs fill, and every cloth panel billows and flutters with
  the weather's wind strength. The canvas's belly and flutter grow with boat speed. When the ship
  slows to a stop the yards drop, the cloth gathers into folds against the yards and the sails
  hang limp. A masthead flag streams downwind.
- **Ship's wheel.** The wheel at the helm turns as you steer (more the faster you are going) and
  also leans on its own toward the wind's direction in the ship's frame, with a slow left–right
  swing riding on top — so it is always moving, even at rest, and shifts as the ship comes about
  or the weather changes.
- **Wake.** Driving carves a wake: disturbance in the ripple field, bow spray, and crest spray
  once the sea gets heavy. Moving forward throws a compact V-shaped wake of displaced water — two
  wave trains peeling off the aft quarters and spreading astern, with transverse waves between
  them. It is real surface relief (lit and reflected like the swell), not painted foam, and it
  builds with speed and fades when she stops. The V is laid along the ship's recent track: a turn
  bends the trail round with her, and once she is straight again the fresh part of the trail is a
  straight V on the new heading. Its shading comes from the wake's own height profile in track
  coordinates, so the crests stay smooth at any mesh density instead of breaking into sparkle.
  No foam rings are spawned behind the stern while driving; foam rings on the open water come only
  from Churn and from rain.
- **Turning.** The helm eases in and out rather than snapping to full turn rate, and the hull
  heels outward into the turn (more the faster she is going), bow lifting slightly; the chase
  camera trails the new heading a little before catching up.
- **Wave splash.** Going over a swell, the bow comes down faster than the water beneath it; a slam
  throws a fan of spray off the bow and overlapping curtains of water off both sides of the forward
  hull (up to 1800 live droplets and mist puffs) scaled by how hard the bow lands and how fast
  the ship is going.
- **Open map.** There is no boundary: the ship can sail anywhere. The ripple field window
  recentres on the ship, and the ocean mesh, its planar reflection and the seabed follow the
  camera, so detail stays with you across the whole sea. The ocean disc reaches 45 km around the
  camera — well past the horizon from every camera height — and the far sea melts into the
  horizon haze, so there is no visible rim or edge in any direction. The seabed is far below the
  surface (46 m) and has no rocks or shallows.
- **Fullscreen on phones.** On touch screens and narrow windows a Fullscreen button appears next
  to Hide UI; it asks the browser for element fullscreen, flips its label to Exit full, and fits
  the renderer to the new viewport. Browsers that do not offer element fullscreen simply do not
  show the button.

## Camera

You start in the **3D chase view** behind and above the ship, so you can see the whole vessel and
her sails. Scroll or pinch to zoom: pulling back moves up to 46 m out, pushing in blends smoothly
down into a **first-person view from the main deck** (0 m). Above 0.25 m, dragging orbits the ship
and the camera turns with the hull as she sails (trailing the heading slightly through a turn); at zero zoom, dragging looks around from the deck
(yaw and pitch, clamped so you cannot flip over). The deck eye is locked to the hull, so it heaves,
pitches and rolls with the ship. `R` returns to the 3D home view and resets both look directions.

## Waves, ripples and Churn

The swell is a shared table of directional waves (`src/waves.js`) evaluated identically by the
GPU shader and by the CPU (ship, spray, seabed). The whole sea is rendered as a polar grid that
follows the camera; waves are evaluated at world coordinates, so they stay put while you roam.
It has a planar reflection, Fresnel sky mix, sun glitter, and a procedural foam layer.

The water is deep and near-opaque: no seabed or rocks show through. **Water clarity** therefore
tints the body colour from deep blue (murky) to bright turquoise (clear) rather than revealing
the bottom.

Whitecaps form only on real crests. `breakerIndex()` in the wave GLSL is built from the same
swell phases as the surface and rises where the strongest swells pile up, so foam appears where
waves actually break and travels with them; the lazy lace pattern on the foam is advected at the
dominant swell's speed for the same reason. Heavier seas lower the breaking threshold and add
wind-blown spindrift off the tallest crests, while calm water stays clean.

Interactive waves come from a CPU finite-difference ripple field (`src/ripples.js`) uploaded as a
texture to the ocean shader. It runs a double-buffered leapfrog wave equation (reads one complete
time slice, writes the next), so waves travel outward and decay to rest instead of growing. The
ship's wake, raindrops and every stir feed the same field.

- **Wave violence** (Conditions panel) scales the swell continuously from *Glassy* (almost flat)
  to *Violent* (huge, steep, foam-streaked seas). At the default *Moderate* setting the sea height
  is the same 0.82 gain as before; the crest-breaking threshold drops as the slider rises, so
  whitecaps spread from a few peaking crests to broad breaking tops.
- **Stir** — hold `Shift` and drag across open water to push ripples wherever you point.
- **Churn** — the Churn button (or `Shift + S`) drops a ring of impulses around the ship wherever
  it has sailed and leaves foam rings spreading outward. Both are purely water effects; there
  are no floating objects in the scene.

## Weather

Weather is part of the same live scene — the three options sit in the Conditions panel and every
system blends smoothly between them over a couple of seconds (`src/weather.js`).

- **Clear** — the original sunny ocean with a light breeze.
- **Rain** — the sky closes over and dims as the wind picks up; GPU-animated rain streaks fall
  around the camera (`src/rain.js`), and roughly two dozen drops per second actually land in the
  ripple field. Those impacts spread as small rings that travel and fade, while the ocean shader
  adds a layer of tiny procedural raindrop crowns on top.
- **Thunderstorm** — dark, heavy cloud deck, no sun disc, darker water, more rain and the
  strongest wind, so the sails fill and flutter the most. Lightning strikes automatically
  **every 20 seconds** (`src/lightning.js`): the countdown arms when the storm becomes active, and
  each strike is a procedural forked bolt ribbon placed in front of the camera with a four-pulse
  flicker (bright leader, dim beat, strong return stroke, low afterglow). The flash is shared with
  the sky/cloud shader, the ocean shader (glitter, sheen, foam and reflected sky) and the seabed,
  and a cold directional light briefly lights the ship and the sea, so the whole scene lights up
  like a real strike. `L` still fires a manual strike in any weather and does not disturb the
  automatic timer.

Rain, wind and thunder are synthesised with WebAudio (`src/audio.js`) from generated buffers and
oscillators — there are no sound files. The rain bed layers a decorrelated stereo pink-noise hiss
(each side through its own low-pass), a mid-band roar of rain on sea and deck, a low rumble, a
resonant wind band that grows with the weather's wind, and a granular droplet-patter loop made
from thousands of tiny damped drops; slow low-frequency swells let the layers breathe like gusts.

Thunder is scheduled for `distance / 343` seconds after its flash, so close strikes crack almost at
once and distant ones arrive as a long rumble. Each clap is layered: a dark rolling tail, four to
six overlapping peals that drift and decay, a fluttering tearing rip and staggered bright cracks
for close strikes, and two sub-bass sine thumps — all sent through a panner into a dry bus and a
3.4 s generated impulse-response reverb so it rolls across the open water.

Browsers only allow audio after a user gesture, so the audio engine unlocks on the first click,
tap or key press; the Sound button (or `M`) mutes it without disturbing the visuals, and if audio
is unavailable every call is a harmless no-op.

## Layout

```
index.html            HUD markup
src/main.js           app loop, camera (deck look + 3D orbit blend), input, joystick, HUD wiring, window.__riptide test API
src/waves.js          shared swell table, wave-violence curve + generated GLSL (GPU and CPU agree)
src/ocean.js          polar surface mesh, planar reflection, foam rings
src/shaders/ocean.js  displacement, normals, sun glitter, foam, rain crowns, lightning flash, haze
src/shaders/sky.js    atmosphere, clouds, sun, god rays, storm deck and lightning-lit cloud glow
src/sky.js            sun path, palette, weather blending, lights and the lightning flash light
src/shaders/seabed.js + src/seabed.js   deep, rock-free sea floor with caustics and flash light (follows the camera)
src/ship.js           procedural tall ship: hull, rigging, animated sails, wheel, wave splash, sailing physics and wake
src/ripples.js        leapfrog finite-difference interactive wave field
src/weather.js        Clear / Rain / Thunderstorm blend state
src/rain.js           GPU rain streaks + CPU raindrop impacts into the ripple field
src/lightning.js      procedural bolt ribbons, flicker envelope, 20 s automatic strikes, thunder queue
src/audio.js          WebAudio layered rain/wind bed and synthesised, reverbed thunder
src/spray.js          splash droplets, spray curtains and mist
src/objects.js        unused procedural prop catalogue (kept from the earlier floating-object version)
src/physics.js        unused rigid-body buoyancy solver (kept from the earlier floating-object version)
tests/smoke.mjs       headless browser checks (camera, sailing, sails, V wake, wheel, open map, wave splash, wave slider, joystick, ripples, weather, lightning timing, layered sound, mobile layout)
```
