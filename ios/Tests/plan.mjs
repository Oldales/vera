// What a pull request's run (.github/workflows/ios.yml) needs a Mac for.
//
// Pictures only depend on the app's own files, the unit tests on everything (made-from.mjs: `screens` and `lab`). Neither is
// needed for what passed before, nor for what is the same as on main: the pull request changes nothing in it.
import { fileURLToPath } from "node:url";

/** [passed]: iphone, small, ipad (their pictures) and units. [same]: screens and lab, whether they are as on main */
export function plan({ kind, passed, same }) {
  const pictures = (device) => !passed[device] && !same.screens;
  const devices = kind === "full" ? ["iphone", "small", "ipad"] : ["iphone"];
  // (the unit tests run on the iPhone only: ios/Tests/lab.sh)
  const units = !passed.units && !same.lab;
  return devices.flatMap((device) => (pictures(device) ? [{ device, only: "" }] : device === "iphone" && units ? [{ device, only: "units" }] : []));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { KIND, IPHONE, SMALL, IPAD, UNITS, SCREENS, MAIN_SCREENS, LAB, MAIN_LAB } = process.env;
  // (nothing known about it is never "the same")
  if (!KIND || !SCREENS || !LAB) throw new Error("KIND, SCREENS and LAB");
  const yes = (hit) => hit === "true";
  console.log(JSON.stringify(plan({
    kind: KIND,
    passed: { iphone: yes(IPHONE), small: yes(SMALL), ipad: yes(IPAD), units: yes(UNITS) },
    same: { screens: SCREENS === MAIN_SCREENS, lab: LAB === MAIN_LAB },
  })));
}
