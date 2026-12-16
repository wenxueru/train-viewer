# Train Viewer guide

[Quick start](../README.md) · [简体中文](guide.zh-CN.md)

## Compare experiments

Open the [six-run demo](../README.md#try-it-with-six-offline-runs) or a folder of training logs. The **Runs** sidebar controls which experiments appear across the dashboard.

| Goal | Action |
| --- | --- |
| Resize the sidebar | Drag its right edge or focus the divider and use the arrow keys. Double-click to reset. |
| Reorder runs | Drag a run name or focus it and press **Alt/Option + ↑/↓**. Each view remembers its order. Pinned runs and groups sort separately. Choose **Sort → Reset** to restore the default order. |
| Select runs | Click the count next to **Runs** to select or clear all runs in the current list. |
| Find a run | Search by name, path, group or tag. Filter by `seed` or another configuration field. Pinned runs stay visible when you filter. Hover over a name to inspect details, pin the run or edit its display name, group and tags. |
| Trace one curve | Hover over a run or legend to highlight it across charts. Click a name to hide or show it. Double-click to see it alone and double-click again to restore the previous selection. |
| Compare seeds | Choose **Group → Run name**. Use **Display → Chart options** to select mean, median, min or max and a band showing standard deviation, standard error or the full range. |
| Set colors and lines | Click the dot beside a run or group. **Auto** changes line styles as colors repeat. The palette beside **Sort** colors runs by configuration or metric. Manual colors take priority. |
| Spot configuration changes | In **Runs → Columns**, select fields. Drag column headers to reorder them or pin a column. In **Compare**, turn on **Diff only** to hide identical values. |

## Build a chart

1. Choose **Add panel**. Select a line chart to plot a metric over time. Scatter and bar charts compare the latest values. Histograms show the distribution at a recorded step.
2. Search for `tokens` under **X-axis**. Under **Y-axis**, select `train/loss` and `validation/loss`, or click **Regex** and enter `/loss$` to match both.
3. Choose a scale beside each numeric axis. Set limits in the original units under **Axes & legend**.
   - **Linear** gives equal space to equal differences.
   - **Log** shows positive values across orders of magnitude.
   - **Sqrt** compresses large values more gently and includes zero. Negative values are hidden.
   - **Symlog** keeps both signs and zero. It is nearly linear near zero and logarithmic farther away.
4. Drag a panel by its title or six-dot handle. Press **Esc** to cancel.
   - In a uniform grid, panels slide aside to show where the panel will land.
   - For mixed sizes or another section, drop at the blue line. Drop on a section heading to place the panel last in that section.
5. Drag a chart’s bottom-right corner to resize panels across the view. Move sideways to change the column count or vertically to adjust height. Double-click the corner to reset. With the handle focused, use the arrow keys to resize or **Home** to reset.

To plot the loss gap, clear the regex, select only `validation/loss` and enter `y - ${train/loss}` under **Expressions → Y expression**.

Use **X** in the Metrics toolbar to set the default horizontal axis. **Auto** uses a shared W&B `define_metric` axis when available and falls back to step.

### Navigate the metric tree

With **Automatic panels** enabled, open **Display → Metric depth** and choose how to split a path such as `train/encoder/block/loss`.

| Depth | Section path | Chart title |
| --- | --- | --- |
| Level 1 | train | encoder/block/loss |
| Level 2 | train → encoder | block/loss |
| Deepest | train → encoder → block | loss |

Fold a branch to hide its descendants. Press `/` to search and clear the search to restore your folds. A branch passes its chart settings to descendants unless you override them. Manually placed panels stay in their sections.

### Inspect a spike

- Hover over a line to read the nearest value. **Elapsed** measures time from the run’s earliest timestamp to that point, including pauses.
- Only timestamped points from individual runs show elapsed time. With **Relative time** on the X axis, read it directly from the axis.
- Charts use scientific notation for nonzero values with an absolute value below `0.001` or at least `1,000,000`. For example, `4.8464e-6` means `0.0000048464`.
- **Sync hover** shows the full readout for the chart under the pointer. Other charts with the same X axis show only the cursor and data points.
- Click a line chart to lock the readout. Click again or press Esc to unlock it.
- Drag a box to zoom both axes. Hold **Shift** while dragging to zoom only the X axis. Double-click to reset. **Sync zoom** shares the X range across charts with the same axis.
- On narrow panels, hover over the status icon to check sampling and loading details.
- Zoom shows the available points immediately. For sampled lines with step, time or a metric on the X axis, Train Viewer then reads the selected range from the logs. **Full detail** means all points in the range are available. Configuration fields and custom X expressions use the overview.
- Under **Display**, choose TWEMA, EMA, running average or Gaussian smoothing. Drag the slider or enter a strength from `0.00` to `0.99`. Section and panel settings use the same controls.
- Enable **Show raw values** to compare the trend with the recorded values. Smoothing uses the loaded points. Grouped curves interpolate within each run’s observed range.

## Inspect output and media

**Logs** supports text search and stream filters. Scroll up to pause following output and choose **Latest** to resume. TensorBoard files in one folder form a run. The viewer reads text events and neighboring `stdout.log`, `stderr.log` and `output.log` files. W&B console records take priority over `files/output.log`.

**Media** displays images, audio, video and point clouds. Use the arrow keys to move between recorded steps. Turn off **Sync steps** to browse each run separately. Keep W&B’s `files/media` folder beside the `.wandb` file. Playback depends on browser codecs. Long media and histogram histories may be sampled.

## Run locally or over SSH

Train Viewer listens on `127.0.0.1` and tries port 6006 first. If it’s busy, the service picks a free port.

- Run `tview -h` to list options and `tview ./logs --port 0` to request a free port.
- To use the latest CLI options, install from the repository with `python -m pip install .`. Use `-p` for `--port` and `tview --version` to check the installed version.

For SSH access, use two terminals.

```sh
# On the training host
tview ./logs --no-browser --port 7000

# On your computer, replacing user@host with your SSH destination
ssh -N -L 7000:127.0.0.1:7000 user@host
```

Open [localhost on port 7000](http://127.0.0.1:7000/) on your computer. In VS Code Remote SSH, the extension handles forwarding.

VS Code reuses a running CLI service for the same paths. Otherwise each window starts its own service and stops it when you close its last panel.

## Workspace preferences

- Choose **中文** or **EN** in the top bar. The workspace remembers your language and sidebar width.
- The browser and VS Code share saved views for the same log paths on the same host. Train Viewer stores them in `$XDG_STATE_HOME/trainviewer`, which defaults to `~/.local/state/trainviewer`.
