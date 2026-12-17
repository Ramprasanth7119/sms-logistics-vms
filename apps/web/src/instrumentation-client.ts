import { config } from "zod";

// Runs before any app code in the browser. zod tests whether it may compile validators with
// `new Function` when the first schema is created; the content security policy reports that test as
// a violation even though zod catches it. `jitless` skips the test (validation stays the same).
config({ jitless: true });
