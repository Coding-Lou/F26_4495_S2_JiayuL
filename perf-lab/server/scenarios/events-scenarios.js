// The event-driven experiment group (E01-E18). Every experiment is implemented; `notRunReason` stays available for a
// scenario registered with `implemented: false` (the run then ends NOT RUN with that reason).
import { E01, E02, E03 } from "./events-a.js";
import { E04, E09, E10, E11 } from "./events-b.js";
import { E05, E06, E07 } from "./events-c.js";
import { E08, E12, E13 } from "./events-d.js";
import { E14, E17 } from "./events-e.js";
import { E15 } from "./events-f.js";
import { E16 } from "./events-g.js";
import { E18 } from "./events-h.js";

export const EVENT_SCENARIOS = Object.freeze({
  E01, E02, E03, E04, E05, E06, E07, E08, E09, E10, E11, E12, E13, E14, E15, E16, E17, E18,
});
