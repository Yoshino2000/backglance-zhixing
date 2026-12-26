<p align="center"><img src="plugin/icon.png" width="96" alt=""></p>

<h1 align="center">Zhixing (知行)</h1>

<p align="center">A Backglance plugin: plan tasks, time them, and see the plan beside what you really did at the computer.</p>

<p align="center"><a href="README.md">简体中文</a> · English</p>

<p align="center"><img src="docs/images/today.en.webp" width="860" alt="Today: the tasks to do on the left, the plan and the actual record of the day on the right"></p>

[Backglance](https://github.com/Tomotsugu-dev/Backglance) (formerly Hindsight) records what you did at the computer, and Zhixing adds the plan. You can time tasks, count apps, categories and websites towards projects, and see the time of each project and task.

Zhixing is made from the open-source desktop app [ZHIXING](https://github.com/Yang-Tianyi-ZYZS/ZHIXING) by 杨天羿 (Yang Tianyi). Tasks, steps, the project timeline, calendars and backups keep its interface. The other pages and the timer are made for Backglance.

<table>
  <tr>
    <td align="center" width="50%"><img src="docs/images/calendar.en.webp" alt="A week in the calendar"><br><b>Calendar</b> · Plan by the hour. The thin bars on the left of each day are what was recorded</td>
    <td align="center" width="50%"><img src="docs/images/chart.en.webp" alt="The timeline of a project"><br><b>Timeline</b> · Drag a bar to move its dates and a dot to set the progress</td>
  </tr>
  <tr>
    <td align="center"><img src="docs/images/time.en.webp" alt="The time of a project"><br><b>Time</b> · Timed tasks plus linked apps, ready to copy as a table</td>
    <td align="center"><img src="docs/images/review.en.webp" alt="A week in review"><br><b>Review</b> · Where a day, a week or a month went, and which tasks were done</td>
  </tr>
</table>

The pictures show made-up sample data.

## Installation

Zhixing needs Backglance 0.11.4 or later. The interface is available in Chinese, English and Japanese.

- In Backglance, open **Settings → Plugins**, look for **知行** in the plugin market, and click **Install**.
- Or download `zhixing-<version>.zip` from [Releases](https://github.com/Yoshino2000/backglance-zhixing/releases). On the same page, under **Install from a file**, click **Open folder**, put the zip there, then click **Refresh** and **Install**.

The install dialog lists the permissions. "Read app window titles and website domains" is marked as high risk. It is only used to split time between projects by website or window title. You can uncheck it, and turn it on later in the plugin's settings. See [Permissions](#permissions).

Zhixing then shows up in the sidebar. The plugin's settings can open it in a window of its own instead. Updates keep your tasks, projects, links, backups and a running timer.

## Pages

| Page | What it shows |
|---|---|
| Today | The tasks for today, and the day so far: the plan on the left, what was recorded on the right. Tasks that are due, planned for today or left over from last time can be added with one click |
| Tasks | Open, important, scheduled and completed tasks. Right-click a task to change its date or project |
| Calendar | A month, or a week by the hour. Drag across an empty time to add a task, and drag tasks to move them or change how long they take. Tasks without a date can be dragged in from **To plan** and take up their estimated time |
| Projects | Progress, the next due date and the time spent. Each project has its tasks, a timeline, and its time over any range of dates |
| Review | The timeline of a day, or a summary of a week or a month: where the time went, the tasks done, and those planned but not finished. Click a piece of activity to count it for a task or a project. Summaries can be copied as text |

## Timer and reminders

- A new task can carry its time and estimate in the same line, such as "Call Sam 12/30 15:00 1h". Dates in words, such as tomorrow, are only read in Chinese.
- While a task with an estimate is being timed, the island counts down what is left. When it runs out you get one reminder, and the timer goes on.
- Forgot to start the timer? You can include the time you had already been working before you started it.
- **Remind me when**: get a reminder the next time you use an app or a category, or come back to the computer. If you came straight from that app when you set it, the reminder waits for the next time you switch to it.
- A task planned for a certain time shows on the island for 3 minutes when that time comes, and you can start the timer from there. No notification is sent. This can be turned off in the settings.

## How time is counted

- Timed tasks: the timer pauses when you leave the computer, and goes on by itself if you are back within 30 minutes. Sleep, and more than two minutes with Backglance closed, do not count. The timer shows on Backglance's island and goes on when the page is closed.
- Links: link apps, categories, websites or windows with certain words in the title to a project, and the time in them counts for that project. This way, time in one browser or editor can go to different projects.
- Links have dates. The first link of an app or a category also covers the past. If you move it to another project, the change starts on the day you choose, and the days before stay as they were. An archived project takes no new time, and goes on from the day it is restored.
- Every second counts once: for the task being timed, or else for the window title, the website, the app or the category, in that order. If several titles match, the one with the most characters wins.
- Links by website or title count from the moment they are made. Window titles are not stored, so earlier time cannot be split by title.

Backglance tells the plugin when you switch to another app or, in a browser, to another web page. So:

- If you go straight to another window of the same app, the title before still counts until you switch apps. If you often do that, timing the task is more exact.
- The window that is open when Backglance starts may only show up on the timeline after you switch once. The daily statistics still add this time to the totals.
- On Windows, Backglance does not report its own window. Time spent looking at Backglance counts for the app before it, as in its own statistics.

## What is stored

- From the day it is installed, the plugin records which app is in front: only the app name, the category and the link that matched. This is kept for two years. You can turn it off or delete it in the settings.
- Window titles and websites are compared with your links when they arrive, and are not written to the database. The titles of the last 8 windows stay in memory so that you can pick one for a link, and are gone when Backglance closes.
- Days before the installation are filled in from Backglance's own daily statistics by category, without a timeline.
- The plugin has no access to the internet. Your data stays on this computer.

## Permissions

You can allow only some of them, and change this later in Backglance's plugin settings.

| Permission | Used for | Without it |
|---|---|---|
| Disk space | Saving your tasks | The plugin does not open |
| `focus.changed` `focus.app` `focus.category` | Pausing the timer when you leave, the timeline and the time of projects, reminders when an app is used | No activity on the timeline, no automatic pause, no reminders by app |
| `focus.title` (high risk) | Splitting the time in one app between projects by website or window title | Links by app and category only |
| `stats.read` `stats.history` | Filling in the days the plugin did not record | Only the time since the installation counts |
| `categories.read` `categories.app.read` | Listing apps and categories when you link them | You can choose from the apps and categories the plugin has recorded |
| `notifications` `notifications.sound` | Reminders | Reminders only show in the top right corner of the page |
| `island` | Showing the timer, reminders and plans on the island | Nothing on the island |

## Compared with the desktop app

- There is no Pomodoro timer: Backglance has the [Focus](https://github.com/Tomotsugu-dev/backglance-focus) plugin.
- Review lists facts, without completion rates or comments.
- There is no folder sync, tray icon, font or background setting: plugins have no permission for these.
- Backups are kept with the plugin's data, up to 64 MB, and can be exported, imported and deleted. Uninstalling the plugin with its data deletes them too.
- To export a calendar or a backup, copy its text and save it yourself: plugin pages cannot write files. Tables can be pasted straight into Excel.
- A library of the desktop app is not brought over.

## Development

You need Node.js 24 and Python 3.

```sh
npm ci
npm test
npm run build
npm run preview -- --demo=en --at=15:40
```

- `npm test` checks the types and runs the tests, on a database with the limits of Backglance. It fails if a text of the interface has no English or Japanese.
- `npm run build` writes `plugin/dist/zhixing-<version>.zip`. The same source always gives the same file.
- `npm run preview` opens the build in a browser, in a stand-in for Backglance. `--demo` or `--demo=en` adds sample data, and `--at` sets the clock. The source of [Backglance](https://github.com/Tomotsugu-dev/Backglance) must be in the folder next to this one.

| Folder | Contents |
|---|---|
| `src/` | The interface of ZHIXING 1.0.0. The plugin uses its task editor, calendars, timeline, backups and more. `hosted` in `src/platform.ts` marks where the plugin differs from the desktop app |
| `plugin/page/` | The pages of the plugin. `theme.css` gives the shared components the colours and controls of Backglance. `pages.css` only styles the plugin's own classes, which start with `z-` |
| `plugin/backend/` | What the desktop app does in Rust (`src-tauri/src/*.rs`), plus the timer, the recorded activity, the links of projects and the island |
| `plugin/background.ts` | Reminders, the timer, recorded activity, the island and the daily backup. The island belongs to the last plugin that called `island.show`, so it is only called when the content changes |
| `plugin/shim/` | Stands in for `@tauri-apps/api` in the build, so that shared components need no change. `forms.ts` submits forms, which the sandbox does not do |

The page and the background script each keep a copy of the data in memory. A change is sent as one `INSERT`, and triggers write all of it at once. If the revision has moved on, the copy is brought up to date and the change is made again. See `plugin/backend/store.ts`. Recorded activity has a table of its own, written by the background script every half minute.

The history of this repository goes on from `3002a10` of ZHIXING. Files that only the desktop app needs were removed.

## License

[MIT](LICENSE) © 2026 杨天羿 (YANG TIANYI). Made into a plugin by Yoshino2000, under the same license. For third-party software, see [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt).
