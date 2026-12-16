# Sports car: a larger sprite stack

![A red pixel-art sports car with white stripes turning in a full circle](sports_car.gif)

This car is 13 flat 64x64 sprites, stacked and turned. It works the same way as the [police car](../police-car), which explains how sprite stacks work and how to use one in a game. The larger slices leave room for curved bodywork, sloped windows, vents and a rear wing.

![The 13 slices, from the chassis up to the roof and wing](slices.png)

## Rebuild it

From the repository root:

```bash
npm install
npm run example:sports-car
```

[`build.mjs`](build.mjs) describes the slices, and [`build-stack.mjs`](../build-stack.mjs) sends them to Pixgen's MCP tools. To repaint the car, change `red`, `red_sh` and `red_hi` in [`palette.json`](palette.json) and run it again.

## How the shape works

- **Curves:** the outline is a list of rows with different widths, wider at the wheels and narrower at the doors.
- **Sloped windows:** each glass slice is shorter than the one below it.
- **Rear wing:** two small posts rise through three slices, with the wing across the top two.
- **Shading:** lower slices use a darker red, and the tops of the fenders use a lighter one.
