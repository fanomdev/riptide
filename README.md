# Riptide — interactive ocean study

![Riptide — a tall ship under full sail on a sunlit open sea with islands on the horizon](public/og.jpg)

A three.js / WebGL ocean you can sail and dive into. The sky, clouds, sun shafts, waves, weather,
rain, lightning, seabed, the tall ship and her sails are generated at runtime from code. The
kelp forest is grown from a bundled plant model (`public/models/`) with two lighter distance
levels simplified from it; the bundled assets are that model (with its compressed textures and
the decoder in `public/basis/`), the compact water recordings that voice the sea, rain and
splashes (`public/sounds/`), and the baked height fields the random islands are shaped from
(`public/models/island-seeds.json`).

## Run

```bash
npm install
npm run dev      # http://127.0.0.1:5200/
npm run build    # production bundle in dist/
```

`npm test` runs `tests/smoke.mjs` in headless Chrome against the dev server (start `npm run dev` first).

The island height fields are regenerated offline with `tools/island-generator.html` (open it through
the dev server, e.g. `/tools/island-generator.html?seeds=11,29,47,83,131,199,263,331`). Add
`?islands=<number>` to the game URL to lay out a different archipelago from the same fields.

## Controls

| Action | Mouse / touch | Keyboard |
| --- | --- | --- |
| Sail forward / reverse | Drag the joystick up / down (touch screens) | `W` / `S` or `↑` / `↓` |
| Steer | Joystick left / right | `A` / `D` or `←` / `→` |
| Look from the deck / orbit the ship | Drag | — |
| Zoom | Scroll / pinch (all the way in = first person on deck) | — |
| Dive below the surface / return to the helm | Dive button in the dock | `F` |
| Swim (while diving) | Joystick (up = where you look, sideways = strafe) | `W` `A` `S` `D` / arrows — move where you look (looking down + forward descends); `Q` / `E` straight down / up; hold `Shift` to sprint |
| Look around underwater | Drag | — |
| Stir ripples | Shift + drag the water | `Shift + S` (same as Churn) |
| Churn the water | Churn button | `Shift + S` |
| Weather (Clear / Rain / Storm) | Conditions panel → Clear · Rain · Storm | `T` cycles |
| Mute / unmute weather sound | Sound button in Conditions panel | `M` |
| Trigger a lightning strike (any weather) | — | `L` |
| Recentre view (back to the 3D chase view); leaves the dive if diving | — | `R` |
| Hide interface | Hide UI button (the joystick stays on screen so you can still sail) | `H` |
| Fullscreen (phones / touch screens) | Fullscreen button beside Hide UI | — |

## Sailing the ship

The ship is a procedural tall ship (`src/ship.js`): hull, decks, masts, yards, rigging, footropes,
channels, anchors, a gilded figurehead, quarter galleries, lanterns, flag and sails are built from
code, and the hull rides the same swell the GPU draws — heave, pitch, roll and yaw all follow the
ocean surface sampled at the hull. The hull is painted with a procedural strake texture (tarred
wales, an ochre gun strake, a cream boot-top and a copper-sheathed bottom).

- **Throttle and steering.** `W`/`S` (or the joystick's up/down) set forward and reverse throttle;
  `A`/`D` steer. Steering authority grows with speed and reverses when backing up. The throttle
  always overrides the wind: release both keys and the ship is handed back to the breeze.
- **Sails answer the wind, not just the throttle.** Canvas goes up as soon as there is any breeze
  and fills with the weather's wind strength, even with nobody at the helm: the seven square
  sails slide up their masts, the gaff spanker and two jibs fill, and every cloth panel bellies
  out and breathes — a slow swell of pressure through the cloth with a quicker ripple riding on
  it, the depth growing with wind strength and with the wind on the quarter. Each square sail
  hangs like a bag from its yard: pinned along the yard and at the sheeted clews, deepest low
  down, its foot sagging and carried forward on the wind, with the yards braced round toward the
  wind when it comes on the beam. The spanker and jibs belly out to leeward whichever way the
  wind lies. With the wind ahead of the beam the canvas falls slack and luffs instead of filling.
  In a flat calm at rest the yards drop, the cloth flattens, gathers into folds against the yards
  and the sails hang limp. A masthead flag streams downwind.
- **She keeps her heading and lets the wind drive her.** With the helm amidships she holds the
  course she was on — she never swings round or heels herself — and the wind pushes her along her
  bow in proportion to how far it lies astern: a gentle walk on a clear day, a real passage in
  rain, better than 2.5 m/s in a thunderstorm. Square sails cannot claw upwind, so pointed into
  the eye of the wind she loses way, stops, and the canvas flattens, gathers into folds and rolls
  back up; it hoists and fills again as soon as there is a breeze on or abaft the beam, or a hand
  on the throttle. A hand on the throttle or rudder takes over immediately.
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
- **Wave splash.** Water is read at 28 stations along both sides of the hull every frame and
  compared with the hull's own height there. When a swell climbs quickly into the ship, or the bow
  drives down into a wave, that station throws water outward and upward: small clusters of mist
  puffs that billow and drift off downwind, sheets pressed up over the bow wash while she is under
  way, and fans of fine droplets that arc back into the sea. Going over a big swell the bow also
  comes down faster than the water beneath it; a slam adds a fan of spray off the bow and
  overlapping curtains of water down both sides of the forward hull, scaled by how hard the bow
  lands and how fast the ship is going. All of it shares one pool of up to 1800 live droplets and
  mist puffs.
- **Open map.** There is no boundary: the ship can sail anywhere. The ripple field window
  recentres on the ship, and the ocean mesh, its planar reflection and the seabed follow the
  camera, so detail stays with you across the whole sea. The ocean disc reaches 45 km around the
  camera — well past the horizon from every camera height — and the far sea melts into the
  horizon haze, so there is no visible rim or edge in any direction. The seabed is far below the
  surface (46 m) and has no rocks or shallows.
- **Random islands.** Eight islands ring the starting water at random bearings and distances
  between 720 m and 2300 m from the spawn, with at least 380 m of open water between any two
  coastlines, so every landfall is a proper voyage; each has its own radius, rotation, height gain
  and seed. Their height
  fields are baked offline from an island noise generator (`tools/island-generator.html`) into
  `public/models/island-seeds.json`; at load time `src/islands.js` shapes each field into a real
  island with a radial falloff and a lobed coastline, and meshes it as a light polar grid with
  vertex-coloured sand, grass and rock lit by the scene's own sun, hemisphere light and fog, so
  islands sit in the same light and underwater haze as the ship. They rise from the waves as
  sandy beaches with grassy hills and rocky steep faces and dissolve into the horizon haze in the
  distance. Every shoreline is reachable: the hull is kept off the real waterline sector by
  sector — following each beach, cove and headland — so she can nose right up to the surf on
  any side of any island (driving straight at the beach stops her at the break of the waves,
  and a glancing pass slides along the coast with her way on). The layout is fixed for a given
  map seed (`?islands=<number>` picks another), so it stays put between reloads.
- **Kelp forest.** The seabed carries a kelp forest grown from the bundled kelp plant model
  (`src/vegetation/kelp.js`, `src/vegetation/kelpModel.js`): every plant is an instance of that
  model rooted on the floor at 46 m, 30–43 m tall, textured with its own colour and normal maps.
  The forest is scattered at random rather than laid out on a grid: the world is divided into
  13 m cells in an 18 × 18 window around the camera, and each cell holds a random 0, 1 or 2
  plants at random spots inside it, with independent random height, girth, spin and sway timing —
  so there are no rows to read, occasional open sand, and pairs or small clumps. Placement is
  seeded by world position, so the forest stays fixed in the world and slides seamlessly as you
  sail or dive. Plants are grouped into four world-fixed sectors and three levels of detail
  (full model near, a simplified 1,200-triangle plant at middle distance, a 186-triangle plant
  far away, switched with a small keep band so nothing flickers); each sector/level is one
  `InstancedMesh` sharing that level's geometry and the one material, with its own bounding sphere
  for frustum culling.

  Every plant moves with the water. A per-plant damped spring on the CPU integrates the slope and
  lift of the same shared swell field that draws the ocean surface at the plant's holdfast, and
  the vertex stage adds the immediate swell response so the plant leans with each passing crest;
  a delayed secondary term samples the swell a moment earlier (later toward the tips and for
  outer fronds) so the upper blades trail the stipe. Both are weighted by the model's own wind
  weights, which are zero at the holdfast, so roots stay planted while the tops swing. Stronger
  waves give stronger slope and lift, so heavier seas bend the forest harder. On top of the
  swell, a slow sweeping current drifts the whole forest from side to side and each frond
  flutters on its own clock, so the plants keep moving even in the still water near the seabed.
  The plant material is still the model's own lit material, extended so each plant's colour
  drifts slightly in value and olive tint, sunlight glows through thin fronds when the sun sits
  behind them, a soft down-welling fill lights the forest while the camera is under water (zero
  above the surface, so the surface look is unchanged), and a faint wet sheen catches the low
  sun along the fronds. The forest takes the same fog and lightning flash as everything else.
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

### Diving

The **Dive** button in the dock (or `F`) leaves the helm for a free-dive camera that starts from
wherever the camera is right now. Drag to look around (pitch up to almost straight up or down),
and move relative to your view: `W` / the joystick's up drives along the gaze, so looking down and
pushing forward sinks you under the surface; `A` / `D` strafe; `Q` / `E` go straight down / up;
`Shift` sprints. The eye never passes through the sea floor, so the deepest it goes is just above
the kelp holdfasts. The ship is not gone while you dive — she keeps sailing on the wind, drifting
on the swell and falling off downwind while ignoring the helm until you return. Pressing `F` again (or the dock button, or `R`) swims back up
and blends the camera smoothly into the ship camera at her current pose.

Immersion is measured against the real, moving surface directly above the eye (the same wave
sampled by the hull), with a small hysteresis band around the waterline and a damped blend, so
passing through a wave at the surface does not flicker. Below the water (`src/underwater.js`):

- **Depth fog and colour.** The scene fades into a thick distance-based blue-green haze whose
  density depends on Water clarity and storm darkness; the sea is deliberately dense, so the kelp
  and reef read within a short swim of the eye and then dissolve into the teal long before the
  edge of the forest. Above the water the fog density is zero, so the surface look is unchanged.
  The fog is ordinary scene fog, so the ship, kelp, fish, islands and any PBR surface fade into it
  without post-processing.
- **The surface from below.** The ocean shader switches to its underside when the eye is under: a
  clear window overhead showing the real sky, sun, clouds and the ship's hull from below, tinted
  aqua and fading to an opaque deep mirror only at the grazing horizon; no surface ripple pattern
  is drawn on the underside. The planar reflection pass is skipped while underwater.
- **The water column.** The sky dome keeps the real sky above the waterline while under (so the
  sun and clouds show through the window), with a blue underwater tint elsewhere; sun shafts
  slant down along the sun's azimuth as broad sheets and thin streaks and carry on to the seabed;
  fine marine snow drifts around the camera in world space, rain streaks and spray droplets fade
  out, and the sun, sky and lightning flash keep lighting the scene so the forest stays readable
  down to the seabed.
- **Light on the lens.** A screen overlay (`src/cameraLens.js`) follows the immersion blend. While
  the camera is under water, soft sun shafts are added over the scene along the sun's direction
  (eyes toward the sun are spared so it never blinds). When the eye rises through the surface, a
  sheet of water slides off the glass as a brief refractive composite and ends clean, with a short
  mist flash on the way in or out. The overlay is a single full-screen quad drawn in the scene (no
  render target or post pass); above water with a dry lens it is hidden and costs nothing, so the
  above-water picture is unchanged.
- **Underwater sound.** Crossing the surface is heard as well as seen: the master mix closes a
  low-pass so the surface world goes hollow and muffled, the open-air sea layers duck, the
  bubble bed comes up, and a splash recording plays on the way in and on the way out. All of it
  follows the same immersion blend, so it eases in and out rather than switching.

## Waves, ripples and Churn

The swell is a shared table of directional waves (`src/waves.js`) evaluated identically by the
GPU shader and by the CPU (ship, spray, seabed). The whole sea is rendered as a polar grid that
follows the camera; waves are evaluated at world coordinates, so they stay put while you roam.
It has a planar reflection, Fresnel sky mix, sun glitter, and a procedural foam layer.

Close to the camera the water is clear enough to make out the kelp forest swaying on the seabed;
it thickens with distance and grazing angles into the opaque deep-blue horizon, so nothing shows
far out and the open sea still reads as deep water. Under the surface the same water is thick
enough (dense teal depth fog) that kelp beyond a short swim fades out of sight. **Water clarity** works on both: it tints the
body colour from deep blue (murky) to bright turquoise (clear) and clears the near water further.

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
  **every 20 seconds** (`src/lightning.js`): the countdown arms when the storm becomes active.
  Each strike grows a fresh fractal channel placed just off the camera's view direction: a main
  bolt that forks again and again as it falls into the sea, plus two crown branches spreading up
  and out from the cloud base. The channel is drawn as soft additive glow ribbons around a tight
  hot core. Its light follows a leader → blinding return stroke → softer echo flicker, and every so
  often a bolt lands much closer and heavier, towering overhead and holding a longer, far
  stronger flash. The flash is shared with the sky/cloud shader, the ocean shader (glitter, sheen,
  foam and reflected sky) and the seabed, and a cold directional light briefly lights the ship and
  the sea from the bolt's side of the sky, so the whole scene lights up like a real strike. `L`
  still fires a manual strike in any weather and does not disturb the automatic timer.

Sound mixes bundled water recordings with a WebAudio synth (`src/audio.js`). The recordings in
`public/sounds/` play as looping layers through a short equal-gain crossfade, so swells breathe
instead of clicking at the seam: a rolling ocean swell with deep rumble, a thick low swell, a
foamy wave wash, an airy crest whoosh, water lapping the hull, an underwater bubble texture, a
sheet of rain, and droplets landing on open water. The sea layers are always present as the surf
bed and rise with **Wave violence**, wind and storm; the two rain layers run through the rain
level. **Churn** and stirring play splash recordings on top. Under and around them the synth
builds the continuous weather: a decorrelated stereo pink-noise rain hiss (each side through its
own low-pass), a mid-band roar of rain on sea and deck, a low rumble, a resonant wind band that
grows with the weather's wind, and a granular droplet-patter loop made from thousands of tiny
damped drops; slow low-frequency swells let the layers breathe like gusts. While the camera is
under water the master low-pass closes, the surface layers and hull lap pull back, the bubble
layer rises and dive / surfacing splashes play as the eye crosses the waterline.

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
src/main.js           app loop, cameras (deck look + 3D orbit blend + free dive), input, joystick, HUD wiring, window.__riptide test API
src/waves.js          shared swell table, wave-violence curve + generated GLSL (GPU and CPU agree)
src/ocean.js          polar surface mesh, planar reflection, foam rings
src/shaders/ocean.js  displacement, normals, sun glitter, foam, rain crowns, lightning flash, haze, underside (Snell's window)
src/shaders/sky.js    atmosphere, clouds, sun, god rays, storm deck, lightning-lit cloud glow and underwater fade
src/sky.js            sun path, palette, weather blending, lights and the lightning flash light
src/shaders/seabed.js + src/seabed.js   deep, rock-free sea floor with caustics and flash light (follows the camera)
src/vegetation/kelp.js       kelp forest: random world-fixed scatter, four sectors x three LODs of InstancedMesh, wave-driven springs
src/vegetation/kelpModel.js  loads the kelp model and its lighter levels, patches the material with the swell sway
src/dive.js           free-dive camera: enter / exit blend, look, view-relative swimming, floor clamp
src/underwater.js     immersion against the moving surface, dense depth fog, uniforms for ocean / sky / rain / spray, marine snow
src/cameraLens.js     lens overlay: sun shafts underwater, water sheet sliding off the glass on surfacing, mist
src/underwater/light.js  shared light model: slanted shaft pattern, god-ray march and lens overlay, fish key
src/islands.js        random islands: loads the baked height fields, shapes and meshes each island, keeps the hull off the beach
src/underwater/particles.js  marine-snow point cloud that wraps around the camera underwater
src/ship.js           procedural tall ship: hull, rigging, animated sails, wheel, wave splash, sailing physics and wake
src/ripples.js        leapfrog finite-difference interactive wave field
src/weather.js        Clear / Rain / Thunderstorm blend state
src/rain.js           GPU rain streaks + CPU raindrop impacts into the ripple field
src/lightning.js      fractal forked discharge channel, glow-ribbon shader, leader/return-stroke/echo envelope, close heavy strikes, 20 s automatic strikes, thunder queue
src/audio.js          WebAudio sea/rain/wind bed (bundled water recordings + synth layers), underwater low-pass/bubble mix, splash one-shots, synthesised reverbed thunder
public/sounds/        bundled water recordings (swell, wash, whoosh, hull lap, bubbles, rain, droplets, splashes)
public/models/        bundled kelp plant model, its two simplified distance levels, and the baked island height fields
tools/island-generator.html  offline generator for the island height fields (island noise, run through the dev server)
public/basis/         KTX2 texture decoder used by the kelp model's compressed textures
src/spray.js          hull-station wave wash, splash droplets, spray curtains and mist
src/objects.js        unused procedural prop catalogue (kept from the earlier floating-object version)
src/physics.js        unused rigid-body buoyancy solver (kept from the earlier floating-object version)
tests/smoke.mjs       headless browser checks (camera, sailing, sails, V wake, wheel, open map, kelp placement/LOD/sway/shading, wave splash, wave slider, joystick, ripples, weather, lightning timing, layered sound + loaded recordings, dive + underwater immersion, sun-shaft lens + surfacing water sheet + underwater audio, islands, wind sails, mobile layout)
```

## License

Riptide is released under the [MIT License](LICENSE) © 2026 fanomdev. Bundled third-party
components keep their own licenses: three.js (MIT) and the Basis Universal KTX2 transcoder
in `public/basis/` (Apache-2.0).
