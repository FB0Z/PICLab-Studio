# PICLab Studio

A virtual copy of the M21403 traffic-light demonstrator board. Upload the `.hex` that MPLAB X builds
for your PIC18F452 and watch it drive the crossroads: vehicle lights, pedestrian lights, WAIT LEDs,
push buttons and four analogue vehicle sensors, wired to the same pins as the real board.

## Use it

Open `index.html` in a browser (double-click works, no install needed), or use the GitHub Pages site.

1. In MPLAB X, **Build**, then upload `YourProject.X/dist/default/production/YourProject.X.production.hex`.
2. Set the **crystal** to the frequency printed on the board's crystal.
3. Place cars on the sensors, press the blue pedestrian buttons, and watch the **Checks**, **Timeline** and **Event log**.

A `.c` file can be uploaded too; it is shown as source for reference. Only the `.hex` runs, exactly as on the real chip.

## What it checks

- Conflicting greens: main + side, main + pedestrian, side + pedestrian
- UK light order on both roads: red → red+amber → green → amber → red
- The three pedestrian green pins (RD0, RE0, RB2) and red pins (RD1, RE1, RB3) switching together
- Watchdog resets when no `#pragma config` bits are set, floating RB0 without pull-ups,
  pins left analogue (ADCON1), ADC clock too fast, stack overflow

## Pin map (from the coursework brief)

| Pins | Function |
| --- | --- |
| RA0 / RA2 | Main road sensors 1 / 2 (analogue) |
| RA1 / RA3 | Side road sensors 1 / 2 (analogue) |
| RB0 | Four pedestrian buttons in parallel, active low, no external pull-up |
| RB4–RB7 | Four WAIT LEDs |
| RD0, RE0, RB2 | Pedestrian green |
| RD1, RE1, RB3 | Pedestrian red |
| RD2 / RD3 / RD4 | Side road green / amber / red |
| RD5 / RD6 / RD7 | Main road green / amber / red |

Assumed until checked on the real board: which road is main (switchable), which corner each WAIT LED
and sensor sits at, the crystal frequency, and which pin drives which pedestrian head.

## Files

| Path | What it is |
| --- | --- |
| `index.html` | Page layout |
| `css/style.css` | Styling |
| `js/pic18.js` | PIC18F452 emulator: instruction set, memory, timers, ADC, ports, interrupts, watchdog |
| `js/board.js` | Board drawing, sensors, buttons, cars, checks, timeline, file loading |
| `js/demo-hex.js` | Demo program shown on first load |
| `demo/demo.asm` | Source of the demo program (assemble with `gpasm -p18f452 demo.asm`) |
| `tools/gpsim-compare/` | Test that runs random programs in gpsim and in `pic18.js` and compares every register |

## Accuracy

300 random programs covering every PIC18 instruction produced identical registers in `pic18.js`
and in gpsim. Timer0/1/2 with high- and low-priority interrupts matched over 400,000 cycles
(interrupt entry may differ by 1–2 cycles). Where gpsim disagrees with Microchip's datasheet
(the OV flag, bit operations through POSTINC/PREINC) the emulator follows the datasheet.

The comparison test needs Linux (or WSL) with `gpasm`, `gpsim`, Python 3 and Node.js:

```
cd tools/gpsim-compare
python3 compare.py 150 1
```