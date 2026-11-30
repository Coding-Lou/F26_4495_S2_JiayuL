# Homepage Events: image attribution

Photographs used for the five demo outdoor events on the homepage, plus a generic fallback. All were retrieved on 2026-11-30.

## License and method

- Source: unsplash.com. Licence: the [Unsplash License](https://unsplash.com/license) (free to use, including commercial use, no permission required; attribution is not required but is appreciated and is given here). The photos are not sold as standalone files.
- No Unsplash API key, login, or credentials were used. Each photo was downloaded once, from its direct `images.unsplash.com/photo-...` URL (`?w=1600&q=80&fm=jpg`; Burnaby Mountain `?w=3000`), then optimized locally with macOS `sips` and stored in `Project/Frontend/public/media/events/`. Nothing is hotlinked at runtime and no `source.unsplash.com` endpoint is used.
- Every photo page URL and image URL below comes from a page that was fetched during sourcing; the location evidence is the photo's own Unsplash title, location tag, description and tags.
- `locationVerified: true` means the photographer's own Unsplash location tag or description names the place. It is metadata evidence, not an independent visual identification. `false` means the photo is only a relevant scenic image: the UI must not claim it shows that exact place.
- Edits: cropped to 3:2 (Lynn Canyon, Buntzen Lake, Deep Cove, Burnaby Mountain) and resized to 1200 px and 600 px wide JPEGs. No other changes.

## Images

### stawamus-chief

| Field | Value |
|---|---|
| Subject | Stawamus Chief (Squamish) and Howe Sound mountains |
| Photo page | https://unsplash.com/photos/cVL-mfF4x9I |
| Title | "The sun is setting over a mountain range" |
| Photographer | Jeremy Vejgman, https://unsplash.com/@jeremy_vejgman |
| Downloaded from | https://images.unsplash.com/photo-1725992828218-274cf27c5cbf |
| locationVerified | true. Location tag "Stawamus Chief, Squamish, BC, Canada"; description "Sunset at the base of the Stawamus Chief"; tags include squamish, howe sound. The frame is layered forested ridges against a sunset sun; the Chief's granite face is not itself recognizable, so the alt text names the area, not a landmark view |
| Local files | `stawamus-chief.jpg` 1200x800, 72,393 bytes; `stawamus-chief-600.jpg` 600x400, 23,820 bytes |
| Alt text | Sun setting in an orange sky over layered forested mountain ridges near Squamish, British Columbia |
| License | Unsplash License |
| Retrieved | 2026-11-30 |

### lynn-canyon

| Field | Value |
|---|---|
| Subject | Lynn Canyon rainforest (North Vancouver) |
| Photo page | https://unsplash.com/photos/a-wooden-path-through-a-lush-green-forest-D0HMEFp36ns |
| Title | "A wooden path through a lush green forest" |
| Photographer | Nikhil Mitra, https://unsplash.com/@nikhilmitra |
| Downloaded from | https://images.unsplash.com/photo-1737146248923-84e345b51293 |
| locationVerified | true. Location tag "Lynn Canyon Suspension Bridge, Park Road, North Vancouver, BC, Canada"; tags north vancouver, cedar, tall trees. It shows a boardwalk through mossy old-growth forest, not the suspension bridge itself |
| Local files | `lynn-canyon.jpg` 1200x800, 210,804 bytes; `lynn-canyon-600.jpg` 600x400, 68,677 bytes. Cropped from a portrait original (lower part, boardwalk kept) |
| Alt text | Wooden boardwalk with a rail winding through a mossy temperate rainforest of tall conifers and ferns |
| License | Unsplash License |
| Retrieved | 2026-11-30 |

Rejected: Glen Jackson ApgwT6bsZk8 and Liam Simpson CmyfWyTxjA8 (Lynn Canyon Suspension Bridge tagged) because a person crossing the bridge is the main subject.

### burnaby-mountain

| Field | Value |
|---|---|
| Subject | Burnaby / Vancouver area at dusk, North Shore mountains |
| Photo page | https://unsplash.com/photos/8tIRgWjda0o (title "City skyline with mountains at dusk.") |
| Photographer | Jonathan Lim, https://unsplash.com/@jonathankslim |
| Downloaded from | https://images.unsplash.com/photo-1750269037746-1611474d636f |
| locationVerified | **false** for Burnaby Mountain. Location tag is only "Burnaby, BC, Canada"; tags canada, burnaby. It shows a dusk view over Burnaby neighbourhoods toward the mountains, not a view from or of Burnaby Mountain Park. The UI must not say it shows Burnaby Mountain |
| Local files | `burnaby-mountain.jpg` 1200x800, 156,087 bytes; `burnaby-mountain-600.jpg` 600x400, 47,553 bytes. Cropped to 3:2 from a 3000x1085 panorama (left tower removed) |
| Alt text | Dusk over Burnaby, British Columbia: lit neighbourhoods below blue mountains under an orange sunset sky |
| License | Unsplash License |
| Retrieved | 2026-11-30 |

Rejected: Aedrian Salazar VMVJtgYtMQo (tagged "Burnaby Mountain Park, Centennial Way", location-verified) because a group of people is the main subject. Replace this image if a people-free, location-tagged Burnaby Mountain photo is found.

### buntzen-lake

| Field | Value |
|---|---|
| Subject | Buntzen Lake (Anmore, BC), lake with evergreen forest |
| Photo page | https://unsplash.com/photos/aerial-photography-of-lake-and-forest-VKMx4lonuLg |
| Title | "Aerial photography of lake and forest"; description "The lake" |
| Photographer | Guillaume Bourdages (graphem), https://unsplash.com/@graphem |
| Downloaded from | https://images.unsplash.com/photo-1515379409267-e636949fba75 |
| locationVerified | true. Location tag "Buntzen Lake, Anmore, Canada"; tags lake, forest, fog, kayak, british columbia |
| Local files | `buntzen-lake.jpg` 1200x800, 141,861 bytes; `buntzen-lake-600.jpg` 600x400, 34,131 bytes. Cropped from a portrait original (forest, lake and kayak kept) |
| Alt text | Misty evergreen forest on the shore of a calm lake under pink fog, with a small kayak on the water |
| License | Unsplash License |
| Retrieved | 2026-11-30 |

Note: a very small, distant kayaker is visible; the person is not the subject and is not identifiable.

### deep-cove

| Field | Value |
|---|---|
| Subject | Deep Cove / Indian Arm inlet and forested mountains (North Vancouver) |
| Photo page | https://unsplash.com/photos/a-body-of-water-surrounded-by-mountains-and-trees-TdCAfJTmwLk |
| Title | "A body of water surrounded by mountains and trees" |
| Photographer | Dmitry Spravko, https://unsplash.com/@kaprion |
| Downloaded from | https://images.unsplash.com/photo-1708035415391-26b8bf2ac8e5 |
| locationVerified | true. Location tag "Deep Cove, North Vancouver, BC, Canada"; tags cove, vancouver, british columbia, sunset, mountains. The tag names Deep Cove; the photo does not name Indian Arm explicitly, though Deep Cove sits on it |
| Local files | `deep-cove.jpg` 1200x800, 139,750 bytes; `deep-cove-600.jpg` 600x400, 40,336 bytes. Cropped from a portrait original |
| Alt text | Calm inlet at dusk with moored boats and a swim platform below forested mountains lit orange by the last sun |
| License | Unsplash License |
| Retrieved | 2026-11-30 |

### outdoor-fallback

| Field | Value |
|---|---|
| Subject | Generic hiking scene, used when an event image fails. Not tied to any local place |
| Photo page | https://unsplash.com/photos/a-path-in-the-middle-of-a-forest-with-a-mountain-in-the-background-kB9krMJYcAQ |
| Title | "A path in the middle of a forest with a mountain in the background" |
| Photographer | Tom Jur, https://unsplash.com/@tomjur |
| Downloaded from | https://images.unsplash.com/photo-1633421458658-4171af3c2de4 |
| locationVerified | not applicable (generic). Location tag is "Babia Góra" (Poland), so it must not be captioned as a British Columbia place |
| Local files | `outdoor-fallback.jpg` 1200x798, 215,544 bytes; `outdoor-fallback-600.jpg` 600x399, 73,997 bytes |
| Alt text | Stone footpath through green mountain pines toward a hilltop under a blue sky with clouds |
| License | Unsplash License |
| Retrieved | 2026-11-30 |

## How to replace an image

1. Find a photo on unsplash.com and open its photo page; confirm the location tag or description and that no person is the main subject.
2. Download one copy from its direct `images.unsplash.com/photo-...?w=1600&q=80&fm=jpg` URL (no API key needed).
3. Crop to 3:2 and resize: `sips -Z 1200 --setProperty format jpeg --setProperty formatOptions 70 in.jpg --out <slug>.jpg`, and `sips -Z 600 ... --out <slug>-600.jpg`. Keep each under about 250 KB.
4. Overwrite the two files in `Project/Frontend/public/media/events/`, keeping the same slug, and update the matching section above (page URL, photographer, download URL, locationVerified and evidence, sizes, alt text, date).
