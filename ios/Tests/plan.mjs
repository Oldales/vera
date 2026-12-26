// What a pull request's run (.github/workflows/ios.yml) needs a Mac for.
//
// Pictures only depend on the app's own files, the unit tests on everything (made-from.mjs: `screens` and `lab`). Neither is
// needed for what passed before, nor for what is the same as on main: the pull request changes nothing in it.
import { fileURLToPath } from "node:url";

/** [passed]: for iphone, small and ipad whether each half of their pictures did (one Mac takes over an hour for all of them),
 *  and units. [same]: screens and lab, whether they are as on main */
export function plan({ kind, passed, same }) {
  const pictures = (device, half) => !passed[device][half - 1] && !same.screens;
  const devices = kind === "full" ? ["iphone", "small", "ipad"] : ["iphone"];
  // (the unit tests run on the iPhone only: ios/Tests/lab.sh)
  const units = !passed.units && !same.lab;
  // (with the first half of its screens)
  const alone = (device, half) => units && device === "iphone" && half === 1;
  return devices.flatMap((device) => [1, 2].flatMap((half) => (
    pictures(device, half) ? [{ device, half: `${half}`, only: "" }] : alone(device, half) ? [{ device, half: "", only: "units" }] : [])));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { KIND, IPHONE_1, IPHONE_2, SMALL_1, SMALL_2, IPAD_1, IPAD_2, UNITS, SCREENS, MAIN_SCREENS, LAB, MAIN_LAB } = process.env;
  // (nothing known about it is never "the same")
  if (!KIND || !SCREENS || !LAB) throw new Error("KIND, SCREENS and LAB");
  const yes = (hit) => hit === "true";
  console.log(JSON.stringify(plan({
    kind: KIND,
    passed: { iphone: [yes(IPHONE_1), yes(IPHONE_2)], small: [yes(SMALL_1), yes(SMALL_2)], ipad: [yes(IPAD_1), yes(IPAD_2)], units: yes(UNITS) },
    same: { screens: SCREENS === MAIN_SCREENS, lab: LAB === MAIN_LAB },
  })));
}
