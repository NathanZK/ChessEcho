# User Journey Flowcharts

This document visually models the actual user experience across ChessProbe's canonical journeys using Mermaid flowcharts. It is written to allow product owners, testers, and developers to inspect, challenge, and verify user interactions without needing to read application source code.

---

## 1. Master Shared-Practice Convergence Architecture

Five distinct user entry points converge into the unified shared-practice shell (`PracticePuzzlesView`), each preserving its own entry context and return routing.

```mermaid
flowchart LR
    subgraph EntryRoutes["Entry Points"]
        EP1["Weaknesses<br/> Library"]
        EP2["Decision<br/> Timing"]
        EP3["Similar<br/> Positions"]
        EP4["Explore<br/> Modal"]
        EP5["Practice Puzzles<br/> Tab"]
    end

    subgraph Shell["Shared Practice Shell"]
        PS1["Mount Board<br/> & Panel"]
        PS2{{"Weakness?"}}
        PS3["Show Recurrence<br/> Stats"]
        PS4["Suppress<br/> Badges"]
        PS5["Interactive<br/> Solving Loop"]
        PS6["Line Exploration<br/> Mode"]

        PS1 --> PS2
        PS2 -->|Yes| PS3 --> PS5
        PS2 -->|No| PS4 --> PS5
        PS5 <-->|"Continue / Exit"| PS6
    end

    subgraph ExitRoutes["Return Navigation"]
        EX1["Restore Weaknesses<br/> Tab"]
        EX2["Restore Decisions<br/> Tab"]
        EX3["Restore Similar<br/> Positions Tab"]
        EX4["Restore Prior<br/> Active Tab"]
        EX5["Return to Catalog<br/> View"]
    end

    EP1 -->|"tab: weaknesses"| PS1
    EP2 -->|"tab: decisions"| PS1
    EP3 -->|"tab: similar"| PS1
    EP4 -->|"tab: prior"| PS1
    EP5 -->|"tab: puzzles"| PS1

    PS5 -->|"Back to … (J01)"| EX1
    PS5 -->|"Back to … (J06)"| EX2
    PS5 -->|"Back to … (J07)"| EX3
    PS5 -->|"Back to … (J08)"| EX4
    PS5 -->|"Back to … (J02)"| EX5
```

*\*Note: Decision Timing (J06) and Similar Positions (J07) positions check database evidence; if the user blundered $\ge 5$ times in that exact FEN, `isWeaknessBacked` resolves true, otherwise recurrence stats remain suppressed. Entry routes pass originating context (`originatingTab: 'weaknesses'`, `'long-decisions'`, `'similar-positions'`, `priorActiveTab`, or `'puzzles'`) to ensure return navigation restores the correct tab.*

---

## 2. Header Tab Journeys

**Supported screens (Agreed, F174)**: ChessProbe is a desktop app: widths from 1280 px and up. Phones and tablets are not supported for now, so no journey, layout rule or test is written for them. The existing header checks at 1024 px stay as a courtesy, not a requirement. This is revisited if a mobile version is planned.

**Rates (Agreed, PO-DEC-23, F188)**: weakness rates show as whole percents ("40%"); an exact position's rate and its progress show one decimal ("33.3%"), as the tests already expect. Counts that go with a rate say so ("4 of 10").

**A page that needs an account (Agreed, PO-DEC-18, F182)**: for a signed-out visitor its empty state reads "Sign in to see your positions." with **Sign in** beside **Go to Import**; for a signed-in user with no connected account it keeps "Connect your Chess.com account on the Import page to see your positions." with **Go to Import**. A returning user whose session expired is never left with only an Import button. **Scope (PO-DEC-27, F192)**: this applies only to a page that has neither a connected account nor a guest path. A guest who imported by username still sees their games, in the Library, Exact-Position Analysis, Similar Positions and My Games as decided; Decision Timing and Progress have no guest path. The Library's variations dialog has no guest path either: a guest keeps "Sign in to see variations." (product owner, 2026-12-04, #956).

**Empty states (Agreed, PO-DEC-31 as narrowed on 2026-12-04 in #956; the journey-line exception decided by the product owner while #956 was implemented)**: a page with nothing at all reads "No <thing> yet." with one button, for example My Games' "No games yet." with "Import Games". A filtered-out list keeps its own wording and its way to clear the filter. Where a journey agreed its own nothing-to-show line (Practice Puzzles' "Import your games to start practising." and "No weaknesses to practise yet.", Exact-Position Analysis's empty states by cause, Progress's nothing-practised line), that line stands.

**Every tab looks and aligns the same (Agreed).** These rules come from one shared place each, so a page never sets its own:
- **Layout:** one shared page container (`data-testid="page-container"`, max 1536 px wide, 32 px side padding), rendered once in `app/page.tsx` around whichever tab is open. Views do not build their own outer wrapper and set no page width or padding; `SectionHeader` is the shared heading. Practice Puzzles is a workspace with no page heading: its board and sidebar sit inside the same container (F27, F71, F72).
- **Type scale:** five named sizes (caption 11 px, body 13 px, emphasis 14 px, section heading 18 px, page heading 24 px) defined once in the theme; pages use the names and never an arbitrary size (F28).
- **Fonts:** normal text, headings, labels, buttons and status messages use the sans font on every tab. Monospace is for data only (moves, evaluations, FENs, timers, counts in a table), applied through one shared "data" style (F29, F70).
- **Enforced by:** `src/__tests__/sharedStyleRules.test.ts` (runs in CI with the unit tests) blocks any new `font-mono`, arbitrary text size, severity name (Blunder, Significant, Critical and so on, which come from the one shared definition), board import (`ChessBoardView`), card markup (`rounded-2xl border border-outline-variant`) or page width (`max-w-[1536px]`, `max-w-5xl` to `max-w-7xl`) in a page, and only lets today's counts go down; only `app/page.tsx` and `components/PageContainer.tsx` may set the page width. `layout/tab-alignment.spec.ts` checks that every one of the seven tabs renders inside exactly one container, in the same place, with its content inside it. `layout/tab-copy-and-type.spec.ts` checks sizes, fonts, the engine name and the retired loss names (Strict, Moderate, Standard, Severe) on every tab. `layout/card-consistency.spec.ts` checks that Exact-Position Analysis, Decision Timing and My Games render their items as shared board cards that look the same (corner radius, padding, a square board). The Playwright checks run in CI through the journey workflow and are marked `test.fail()` until the shared place is built, then the marker is removed and they enforce it. All of these are tolerant on purpose: positions allow 2 px and sizes half a pixel, they wait for the page itself instead of fixed times or a quiet network, and the source check fails only on new violations, so a rounding difference or a cleanup never breaks CI.
- **Names:** evaluation loss is Inaccuracy (0.30–0.80 pawns), Mistake (0.80–1.50) and Blunder (1.50+) on every page and in every filter. Timing is Minor, Significant and Critical, as Decision Timing already names it. Each set is defined once, as an enum with its display names and thresholds in one shared module, and every page, filter, badge and label takes its names from it: no component spells a name itself (F79, F82). The backend enums are renamed to match, not only the frontend: one `EvaluationLossSeverity` (`INACCURACY`, `MISTAKE`, `BLUNDER`) replaces the two evaluation-loss enums that disagree today, and `DecisionSeverity` (`MINOR`, `SIGNIFICANT`, `CRITICAL`) stays; a test in CI fails if the frontend and backend definitions differ (F87; backend [#898](https://github.com/NathanZK/ChessEcho/issues/898)). "Strict", "Moderate", "Standard", "Severe", "Long think" and the like are not used (F78, F79).
- **Board cards (Agreed):** every card with a board on it, in the Weakness Library, Exact-Position Analysis, My Games, Decision Timing, Similar Positions and the evidence lists, is built from one shared board card component, and every list of them uses one shared responsive grid and the same loading, empty, error and "Load more" states (F85, F109). Today there are five card components of their own (`GameCard`, `PositionCard`, `LongDecisionCard`, `SimilarPositionCard`, `EvidencePositionCard`) and the Library's card written inline in `WeaknessLibraryView`. The Library and Exact-Position cards in particular share one base. The base shows the board, a badge, the band of the average loss, the stats (rates by inaccuracy / mistake / blunder, per-speed timing, and results in your games) and an actions area. Each page extends it for what is its own: the Library adds "See variations", Exact-Position adds "View Games". Small boards elsewhere (variations, similar positions) use the same board component and extend it the same way (F85).
- **Every time you played a position (Agreed):** one shared expandable list of occurrences, newest first, with the date, the move played, its band and a "View game" link, used by the Library variations and by Exact-Position cards (F97, F85).
- **Reuse:** what can be shared is shared. A page that needs something every tab could use adds it to the shared place instead of building its own (F71).

### 2.1 Weakness Library (J01)
*User goal: See which groups of related positions I keep getting wrong, ranked by how much they cost me, build and rebuild them when I choose, and practise them.*

Clusters are built by a discovery job, the only way clusters are created. One build covers both cluster types (Structural and Dynamic). Nothing builds on its own: not an import, not opening the library.

```mermaid
flowchart TD
    C1["Open Weakness Library<br/>(#weaknesses)"] --> C2{{"Account or<br/>username?"}}
    C2 -->|"No"| C3["'Connect Account' prompt<br/>(points to Import Games)"]
    C2 -->|"Yes"| C4["GET /api/weaknesses/recurring<br/>(both types)"]
    C4 -->|"Never built"| C5["'Build clusters'"]
    C5 -->|"Press"| C7["Build both types: progress,<br/>Cancel, Retry"]
    C7 -->|"Completed"| C4
    C4 -->|"Built, none big enough"| C6["'No recurring patterns<br/>found in your games yet.'"]
    C4 -->|"Clusters"| W3["One ranked list of weakness cards<br/>(type badge, criticality, rates)"]

    W3 -->|"New games since<br/>the last build"| C14["'12 new games since these<br/>clusters were built.' with<br/>'Rebuild clusters'"]
    C14 -->|"Rebuild clusters"| C7

    W3 -->|"See variations"| W5["Variations modal"]
    W5 -->|"View game"| W11["Chess.com game<br/>at that ply"]
    W5 -->|"Practice position"| P["Practice Puzzles queue (J02),<br/>scoped to this weakness"]
    W3 -->|"Practice"| P
    P -->|"Back to Weakness Library"| W10["Back to the card list or<br/>variations modal it came from"]
```

**Key Interaction Details (J01):**
- **One ranked list (Agreed)**: Structural and Dynamic weaknesses appear together in one list with a type badge on each card; there is no type picker. They are ranked by how costly they are (the mean evaluation loss of their mistakes), ties broken by how often they occur. *Changes from today*: you pick Structural or Dynamic first, and clusters are ordered by blunder rate.
- **Card**: The representative position on a board labelled "Representative position", the number of variations, the criticality, the rates, and per-speed average decision time with its `DecisionTimingPolicy` severity (for example "Rapid: 125 s, Critical"). Actions: "See variations" (or click the board) and "Practice". *Changes from today*: separate mistake and blunder rates, a severity-count speed profile, and "Inspect Evidence" / "Practice This Weakness".
- **Criticality (Agreed)**: The `EvaluationLossPolicy` band of the weakness's mean mistake loss: Inaccuracy (0.30–0.80 pawns), Mistake (0.80–1.50) or Blunder (1.50+), the same names as the backend's `EvaluationLossSeverity` (F79, F87). Because the list is ranked by the same measure, labels never rise further down the list.
- **Results in your games (Agreed)**: Each card also shows how those positions went in your actual games, in the same words as Exact-Position Analysis: "Wins 4 · Draws 1 · Losses 5" and "45.0% score rate", counted over the games where any of the cluster's positions occurred. The opening name and "your decisions in source games" are not shown: a cluster holds many positions, so neither describes it (F86; backend #886).
- **Rates (Agreed)**: Each card shows one bar that splits all the cluster's occurrences into Played well, Inaccuracy (0.30–0.80 pawns), Mistake (0.80–1.50) and Blunder (1.50+), with the line "Played well 20% · Inaccuracy 20% · Mistake 40% · Blunder 20%" under it. There is no selector: the bar shows every share at once, good moves included. No other filters: every position in the cluster counts. **Unanalysed occurrences (Agreed, PO-DEC-14, F178)**: the engine only analyses positions you reached at least 5 times, so some occurrences have no evaluation. The shares are over the evaluated occurrences, and the card adds the line "9 of 12 not analysed yet"; with none evaluated, only that line shows (never "0%"). Backend [#903](https://github.com/NathanZK/ChessEcho/issues/903) AC4 (left out of both rates and counted). Analysing positions reached fewer than 5 times is a possible later backend change. *Changes from today*: separate mistake and blunder rates, and, in the earlier decision, a selector (F114; backend [#886](https://github.com/NathanZK/ChessEcho/issues/886), `evalLossPercentages`).
- **Colours (Agreed, F157)**: One four-step ramp for the bands, on the bar, the variations and every row: red for a Blunder, orange for a Mistake, yellow for an Inaccuracy, green for Played well. The band's name is always written beside its colour, so colour is never the only signal. Each variation's small board has a border and label in the colour of its headline band, the most severe band among its occurrences. Each row of "Show all" is coloured by its own band, so one blundered game and one well-played game of the same position read at a glance (F114). *Changes from today*: no colours; the earlier idea of yellow for a Mistake and a lighter yellow for an Inaccuracy is replaced by the ramp.
- **Variations modal**: The representative in the centre and each variation as a small board linked to it, each showing how many times that position occurred, how many of those you played well ("Played well 1 of 3", shown once every time is listed), when you last played it, and offering "Practice position" and "Find similar positions". "Show all 3 times" expands the variation into every time you played it, newest first, good moves included: the date, the move you played, its band (Played well, Inaccuracy, Mistake or Blunder) a "View game" link to Chess.com at the exact ply (`buildExactPlyChessComUrl`), and "Analyze" (or "View analysis" when the game is analysed) opening My Games at that move. The same expandable list is used on Exact-Position cards (3.4). Boards reuse the Weakness Analysis board component. *Changes from today*: occurrence counts only, with no dates, moves or bands (F97; backend [#886](https://github.com/NathanZK/ChessEcho/issues/886)).
- **Practice (Agreed)**: "Practice" on a card, or "Practice position" on a variation, opens the Practice Puzzles queue (J02) scoped to that weakness, starting at that position. There is no separate cluster puzzle list; J02 is the only practice queue. "Back to Weakness Library" returns to the card list or the variations modal it came from (F122; the same single "Back to …" as every entry, R05). A weakness with no playable position shows "Nothing to practise yet" instead of "Practice". *Proposed, not yet confirmed*: each variation board shows its Solved / Attempted / Not attempted status.
- **Not analysed (Agreed)**: With games imported but not analysed, the library says "Your games need analysing before weaknesses can be found." with "Analyze my games", the same control as Exact-Position Analysis (J05, F74). Clusters are built only from analysed positions.
- **Build (Agreed)**: With nothing built, the page shows "Build clusters", which builds both types in one job. It never starts by itself. A build shows "Discovering Recurring Weaknesses..." with its stage and percentage, "Cancel Discovery", and on failure "Discovery Failed" with "Retry Discovery". A cancelled or dismissed build leaves "Clusters haven't been built yet." with "Build clusters". **While your games are being prepared (Agreed, PO-DEC-15, F179)**: the page shows "Getting your games ready for similar-position search: 120 of 300 positions." and "Build clusters" is disabled until preparation is ready, or has partly failed with its own notice. The backend keeps the first snapshot it builds, so building early would freeze thin Dynamic clusters. Backend [#908](https://github.com/NathanZK/ChessEcho/issues/908); one shared hook serves Import, Similar Positions and the Library. *Changes from today*: picking a type with no clusters starts a build, per type.
- **One build at a time (Agreed)**: While a build or rebuild runs, "Build clusters" and "Rebuild clusters" are disabled and nothing starts a second job (F38).
- **A build survives leaving the tab or reloading (Agreed)**: Returning to the library, or reloading (signed in or as a guest), shows the running build's progress at its current stage (F40; needs #887).
- **Results are reused (Agreed)**: Opening the library or returning to it reads the stored clusters; it never rebuilds them (F34).
- **Built, but no clusters (Agreed)**: A cluster needs at least 10 positions (fixed). If a build finds none, the library says "No recurring patterns found in your games yet." and does not build again (F39).
- **Rebuild (Agreed)**: When games have been analyzed since the last build, a notice counts them ("12 new games since these clusters were built.") with "Rebuild clusters", which rebuilds both types. The current clusters stay usable during the rebuild and remain if it is cancelled or fails. If a rebuild replaces the weakness you are practising, Exit lands on the rebuilt list with "These clusters were rebuilt while you were practising." (#887).
- **Weakness identity across rebuilds (Agreed, PO-DEC-09)**: A weakness has no identity of its own. A rebuild can renumber and reorder clusters, which is harmless because nothing is stored under "weakness 2": practice and progress belong to exact positions, and a cluster's practice history and progress are derived from its current members (see 2.6; backend [#903](https://github.com/NathanZK/ChessEcho/issues/903)).
- **Loading and errors**: "Loading Weakness Clusters..." while stored clusters load; a failure shows "Failed to load recurring weaknesses: …" with "Retry". The variations modal shows a loading message, and on failure an error with "Retry".
- **No account**: Without a signed-in account or a guest's imported username, the page shows the sign-in empty state of section 2 (PO-DEC-18, PO-DEC-27) and nothing builds.
- **Guests who imported games**: Clusters are built and read by Chess.com username (#832); the job is polled with its guest access token. The variations dialog asks a guest to sign in ("Sign in to see variations."); no guest read of a cluster's positions is added (product owner, 2026-12-04, #956).
- **Status**: Agreed with the product owner in the #851 walkthrough, except items marked proposed or open.

### 2.2 Practice Puzzles (J02)
*User goal: Start practising my most costly recurring weaknesses straight away, without choosing first, and move between weaknesses when I want.*

Practice Puzzles is the only practice queue for the clusters the Weakness Library (J01) builds: every puzzle is a member position of a Structural or Dynamic cluster. Exact-position weaknesses are practised only from the Exact-Position Analysis tool.

```mermaid
flowchart TD
    P1["Header: Practice Puzzles"] --> P2{{"Any clusters?"}}
    P2 -->|"No"| P3["'No weaknesses to practise yet.'<br/>with 'Go to Weakness Library'"]
    P2 -->|"Yes"| P4["Puzzle 1 of the most costly weakness:<br/>'Puzzle 1 of 3 · Dynamic weakness 1 · Blunder'"]
    J1["J01: Practice on a card<br/>or a variation"] --> P4
    P4 --> P5["Solve (shared practice board;<br/>exploring: J03)"]
    P5 -->|"Next / Prev Puzzle"| P4
    P5 -->|"Next / Prev Weakness"| P4
    P5 -->|"Filters"| P4
```

**Key Interaction Details (J02):**
- **Landing (Agreed)**: "Practice Puzzles" in the header opens the first puzzle of the most costly weakness, ready to solve, labelled "Puzzle 1 of 3 · Dynamic weakness 1 · Blunder". Weaknesses are ranked as in J01, across both types. *Changes from today*: the first exact-position puzzle, labelled only "Puzzle 1 of 3" (F43).
- **Opened from J01 (Agreed)**: "Practice" on a J01 card or "Practice position" on a variation opens a queue of that weakness only, starting at that position. "Prev Weakness" / "Next Weakness" are hidden; on its last puzzle "Next Puzzle" becomes "Done", which returns to J01, as does "Back to Weakness Library". The page's filters do not apply to this queue.
- **Moving around (Agreed)**: "Prev Puzzle" / "Next Puzzle" within the weakness; "Prev Weakness" / "Next Weakness" between weaknesses. "Next Puzzle" on a weakness's last puzzle continues to the next weakness's first puzzle. After the last puzzle of the last weakness, a finish screen says "You've practised every weakness." with "Start again" and "Go to Weakness Library". *Changes from today*: "Next Puzzle" wraps from the last puzzle back to the first (F45).
- **After a miss (Agreed)**: A missed puzzle (a wrong move, your game's move, "Time's up", or a solve after Hint; see J03) moves to the end of the current weakness's puzzles for this session, so it comes back before you leave the weakness; scheduling brings it forward again in later sessions (#888).
- **A position in two weaknesses (Agreed)**: A position that belongs to both a Structural and a Dynamic weakness appears under each, with one shared attempt history (#888 AC4).
- **Weaknesses with nothing to practise (Agreed)**: A weakness whose positions have no engine best move is skipped: the queue never lands on it. J01 shows it with "Nothing to practise yet" instead of "Practice".
- **Weakness tags (Agreed)**: "Loss weakness" when your move there lost 1.50 pawns or more; "Decision timing weakness" when your think there was Significant or Critical for that speed (`DecisionTimingPolicy`, for example Blitz from 30 s, Rapid from 60 s). A puzzle can have both or neither.
- **Filters (Agreed)**: Type (Structural / Dynamic), weakness tag (Loss / Decision timing), speed (Rapid / Blitz / Bullet), side (Both / White / Black), and minimum mistakes, on the practice page itself. No threshold filter. When nothing matches, "No puzzles match these filters." with "Clear filters". Filters stay while you switch tabs and reset on reload and when J01 opens a weakness. *Changes from today*: side, threshold and minimum mistakes over exact-position weaknesses.
- **No catalog (Agreed)**: There is no "Browse Puzzles" catalog; browsing weaknesses is the Weakness Library (J01). *Changes from today*: "Browse Puzzles" opens a grid of exact-position puzzles.
- **Where puzzles come from (Agreed)**: `GET /api/puzzles` serves the clusters' member positions, scheduled within a weakness and recorded as today (#888).
- **Nothing to practise (Agreed)**: With no games imported, the page says "Import your games to start practising." with "Import Your Games Now". With games but no weaknesses (never built, or none big enough), it says "No weaknesses to practise yet." with "Go to Weakness Library". There is no fallback to exact-position puzzles, and building happens only in J01. *Changes from today*: one message, "No weakness positions detected yet for <username>…", pointing to Import Games.
- **A rebuild while practising (Agreed)**: If a rebuild finishes while you practise from the header, the current puzzle stays until you move on; then "Your weaknesses were rebuilt." shows and the queue restarts from the most costly rebuilt weakness (#887).
- **Engine label (Agreed)**: No engine name or depth anywhere in practice or exploration (J03). *Changes from today*: a fixed "Live Archive • Stockfish 16.1 depth 22" label (F42).
- **Return Navigation**: A "Back to …" button appears only when practice was entered from another tab; direct entry shows none.
- **Reload (Agreed, PO-DEC-02)**: A reload returns to the puzzle you were on, unsolved, with filters reset; if that puzzle is no longer in the queue, to the first puzzle of the most costly weakness. *As today* for the place in the queue; *changes from today*: filters are kept across reloads in local storage (F45).
- **Status**: Agreed with the product owner in the #851 walkthrough.

### 2.3 Line Exploration (J03)
*User goal: After solving a position, explore the lines that follow it and train calculation.*

```mermaid
flowchart TD
    S0["Puzzle<br/> (from J01, J02 and J06–J08)"] -->|"Best or acceptable move"| E0["Solved puzzle"]
    S0 -->|"Your game's move"| S1["Recurring Weakness Detected!"]
    S1 -->|"Try again"| S0
    S1 -->|"Explore this decision"| E1
    E0 -->|"Continue Exploration →"| E1{{"Choose how you<br/> want to explore"}}
    E1 -->|"vs ChessProbe"| E2["You move,<br/> ChessProbe replies"]
    E1 -->|"Play Both Sides"| E3["You move<br/> for both colours"]
    E1 -->|"Challenge Mode"| E4["Enter N candidate moves<br/> (+ Add candidate move);<br/> Submit once all N entered"]

    E2 -->|"Pick from<br/> Alternative responses"| E5["Follow a<br/> different reply"]
    E5 --> E2
    E2 & E3 & E4 --> E6["Move feedback:<br/> best / good with loss,<br/> eval bar updates"]
    E6 -->|"Switch mode<br/> (mode buttons)"| E1
    E6 -->|"Hint (your turn only)"| E9["Highlight the piece<br/> of the best move"]
    E9 --> E6

    E0 -->|"Train Blindfold"| E7["Blindfold: same layout,<br/> pieces invisible on an empty board,<br/> calculation in its own card"]
    E6 -->|"Train Blindfold"| E7

    E6 -->|"Exit"| E0
    E4 -->|"Finish Challenge"| E0
    E7 -->|"Reveal board (eye)"| E6
    E0 -->|"Exit"| E8["Originating journey's<br/> return destination"]
```

**Key Interaction Details (J03).** Items marked *Agreed* were decided by the product owner in the #851 J03 walkthrough; the rest describe the current implementation and are confirmed when J03 is walked.
- **Challenge Mode (Agreed)**: The prompt asks for N strong candidate moves (N is the number of strong candidates, at most 3). One move input is shown; "+ Add candidate move" adds another, up to N. "Submit Candidates" stays disabled until N moves are entered. (Today: one free-text field for comma-separated moves, "Find up to N", and Submit enabled as soon as any text is entered; finding F19.)
- **Hint (Agreed)**: "Hint" is in the journey both while solving and during exploration, and is enabled only when it is the user's turn. It highlights the piece that makes the best move in the current position. (Today: disabled once the puzzle is solved; in exploration it is enabled only while ChessProbe's reply is pending and targets that reply; finding F21.)
- **Blindfold (Agreed)**: "Train Blindfold" changes nothing on the page except that the pieces become invisible: the board stays in place as an empty board, and Timed Training, the mode buttons, attempts, and evidence all stay visible. The blindfold calculation controls appear in their own card. (Today: the board is replaced by a "Board hidden" panel and the whole sidebar is replaced by the notation exchange; finding F20.)
- **Timed training (Agreed, in journey; on by default, F126)**: Timed Training (Off, Stopwatch, Countdown with an allowed time) sits directly below the "Target Opening Weakness" heading and its opening name. It times the puzzle: Stopwatch counts up; Countdown shows elapsed against the allowed time (15–120 s). On solve the badge freezes at the solve time and the time is recorded with the attempt. If the Countdown reaches zero first, "Time's up" shows and the attempt is recorded as expired; the user may still finish the puzzle, but that solve is not recorded as timed. Exploration is untimed: the badge keeps showing the solve time. (Agreed in the J03 walkthrough; this is today's behavior. Today Timed Training sits inside the collapsible Puzzle Settings section; finding F22.)
- **The browser Back button (Agreed, F171)**: Moving between tabs adds history entries, so Back and Forward step through the tabs. Starting practice from any page adds an entry of its own, and Back from the practice view does what "Back to …" does: it returns to the page you came from, in one press. A dialog (Explore a position, the variations) has its own entry, so Back closes it and stays on the page. *Changes from today*: Back from practice leaves the URL on `#puzzles` with no board, and a second Back is needed.
- **Back goes one level (Agreed, PO-DEC-16, F180)**: "Back to …" always returns to the page that opened the practice view, and the page keeps no history beyond that. A trip from practice to Similar Positions ends there: Similar Positions offers one way back (to that practice position, F139), and practising a result from it makes Similar Positions the new page to return to. There is no return stack. *Changes from today*: undefined past one level. **Clarified (PO-DEC-22, F187)**: each page remembers only the page that opened it. Similar Positions opened from a practice position keeps one "Back to <that practice position>" even after you practise a result and press "Back to Similar Positions"; the practice page you reach from a result remembers Similar Positions, not the earlier one. Nothing is stacked.
- **No comparable score (Agreed, PO-DEC-05, F170)**: When the engine cannot compare moves in a position, for example a forced mate is on the board, the page says "The engine can't compare moves here. A forced mate is on the board." and the attempt is not scored: it counts as neither solved nor failed and records no best time. Queues are not filtered, since a lost position can still be a real mistake. The evaluation answers with no score for the move (`evalCp` null) when the loss cannot be computed, and every entry, a position with a stored target included, sends such a move to the evaluation (a small backend change replacing "no backend change", decided by the product owner while #956 was implemented).
- **No Puzzle Settings (Agreed)**: The practice panel has no Puzzle Settings section (Color, Min Mistakes, Apply). Color and minimum-mistake filtering stays in the Practice Puzzles catalog (J02). The panel is shared, so this applies to practice opened from J01, J02 and J06–J08. (Finding F22.)
- **Moves in SAN (Agreed)**: Every move shown to the user (ChessProbe's reply, alternative responses, the move list) is in SAN, for example "Nf6", never UCI such as "g8f6". (Today the engine's UCI is printed as is; finding F18.)
- **Evaluation bar (Agreed, in journey)**: The bar follows every move in exploration. The bar is consistent with the loss shown for the move (verified in the walkthrough by playing Nf6 after d4).
- **Moves-left counter (Agreed)**: A counter at the top of the practice view shows how many of the user's own moves are left; the opponent's forced replies are not counted. In a puzzle it is always shown, from before the first move: a one-move puzzle shows "1 move left", and a puzzle whose forcing line needs three of the user's moves shows "3 moves left". The user plays the whole forcing sequence themselves. In exploration the same counter follows the current line and shows "0 of 0 moves left" once a quiet position is reached. Candidate replies keep their "+N plies" label. The data comes from the continuation endpoint (`GET /api/puzzles/continuation?fen=…`), which returns each candidate's forcing line (`continuationSanMoves`, `pliesResolved`) for any position, including the puzzle's starting position; no backend change is expected. After every acceptable move (the target move or any other acceptable move), the continuation endpoint is called for the new position and the counter is recomputed from that response, so it follows the line actually being played. The display only changes: no new backend endpoint or field. (Today the board auto-plays forcing lines and no counter exists; finding F23.)
- **Previous / Next Move (Agreed)**: In vs ChessProbe, one "Previous Move" undoes ChessProbe's reply and the user's move together, so the user is always back on their own turn and never left to play ChessProbe's colour. "Next Move" re-applies the same pair. In Play Both Sides and Challenge Mode, one press steps one move. (Today one press undoes only ChessProbe's reply; finding F17.)
- **Explore this decision**: When the user plays the move they played in their game, the panel shows "Recurring Weakness Detected!" with "Explore this decision" and "Try again". (Any other rejected move shows "Not the Recommended Move", which also offers "Explore this decision".) "Explore this decision" opens exploration from the user's move, so they can see why it was weak; it is the second entry into J03.
- **Try again**: Resets the puzzle to its starting position. The moves-left counter returns to the full count.
- **Finishing Challenge Mode (Agreed)**: After a correct submission the app says "Excellent. You found all N strong candidates" and offers "Finish Challenge", which leaves exploration and returns to the solved puzzle (as today).
- **Entering and leaving blindfold (Agreed)**: "Train Blindfold" is a toggle. Pressed, the pieces disappear and the same button becomes "Reveal board" with an eye icon; pressing it shows the pieces again and leaves blindfold. There is no separate reset or exit control: a move is undone with "Previous Move", as anywhere else. (Today blindfold has its own show/hide, reset, and exit controls; finding F20.)
- **Modes**: "vs ChessProbe" (ChessProbe responds to your moves, shown as "ChessProbe played …"), "Play Both Sides" (you choose moves for both players), "Challenge Mode" (find N strong candidate moves; ChessProbe won't respond).
- **Alternative responses**: In vs ChessProbe, the other candidate replies are listed and selecting one continues the line from it.
- **Move feedback**: The best move shows as best; any other move shows "Good move. It loses X pawns compared with the best move (…)". The evaluation bar follows each move.
- **Mode switching**: The three mode buttons (vs ChessProbe, Play Both Sides, Challenge Mode) sit above the exploration panel; their group has no visible label. The board position is kept. Pending replies, listed alternatives, and Challenge branches are cleared.
- **Blindfold calculation**: "Train Blindfold" is available on the solved puzzle and during exploration. Moves are entered in the blindfold card and checked; an illegal move shows "Illegal move. Check your visualization."
- **One practice view for every entry (Agreed, F122–F125)**: The practice view is the same whichever page opened it: Practice Puzzles, the Weakness Library, Exact-Position Analysis, Decision Timing, Similar Positions, Explore a position, and, from My Games, "Practice this mistake" and a similar position. The same set of actions applies at every stage:
  - **Before solving**: "Hint", "Find similar positions" (it opens Similar Positions with this position and returns here), "Flip", "Reset", the sound switch and "Previous Move" / "Next Move". "Find similar positions" stays after a wrong move and after solving too (F132).
  - **After a wrong move**: "Try again", "Explore this decision" and "Train Blindfold", with "Hint" still there.
  - **After solving**: "Continue Exploration" and "Train Blindfold", and the "Failed" and "Solved" counts for your answers, for every position including one you typed in.
  - **Exploring**: the same three modes (vs ChessProbe, Play Both Sides, Challenge Mode), and exiting exploration returns to the solved position, not to the page that opened practice; only "Back to …" leaves (F123).
  - **No "Puzzle Settings" and no "Browse Puzzles"** anywhere (Puzzle Settings was removed in J03, F22; the catalog in J02). *Today* both still appear on every entry (F124).
  - **One way back**: a single "Back to …" naming the page you came from, and none when practice was opened from Practice Puzzles itself. Today Decision Timing, Similar Positions and Explore a position show three ("Back to …", "Exit" and "Return to …", and two "Exit" buttons after a wrong move). **The label (Agreed, PO-DEC-21, F186)**: "Back to " plus the page's header name: Weakness Library, Exact-Position Analysis, Decision Timing, Similar Positions, My Games, Import Games, Progress. Practice Puzzles has none, since it is where practice lives. The tab keeps its name during an exploration. *Changes from today*: "Back to Weaknesses" for the Library and Exact-Position, "Exit", and "Return to …" on different entries.
  - **Queue buttons**: "Prev" / "Next" Puzzle and Weakness appear when you are practising a queue (J02, or a queue opened from J01). Practice opened from Exact-Position Analysis also keeps "Puzzle n of m" with "Prev Puzzle" / "Next Puzzle" through its list (PO-DEC-34, product owner, 2026-12-04, #956); the other entries open one position.
  - **Extra, never a replacement**: what a source adds sits beside this set: the comparison with your game move and think time (J06), "Your decisions in source games" (J09), the matching-structure note (J07).
  - **Counts for typed-in positions** need an identity for a position with no stored row (backend [#906](https://github.com/NathanZK/ChessEcho/issues/906)).
  - **Enforced by**: `layout/practice-view-parity.spec.ts` plays a wrong move and a right one and explores from every entry (the eight listed above) and compares the actions, the counts, the exploration exit and the single way back; `src/__tests__/sharedStyleRules.test.ts` blocks any new branch on where a position came from (`source === '…'`, `isSimilarPosition` and so on; 36 today, only ever fewer). *Today*: Practice Puzzles, Exact-Position and the My Games entries already offer Hint, Train Blindfold, the counts and the full exploration path; Decision Timing, Similar Positions and Explore a position do not (F122), and their exit from exploration leaves practice (F123).
  - **Timer (Agreed, F126)**: The stopwatch is on by default from every entry except Explore a position (a typed-in position has no timer, but it has the counts). It starts when the position is shown, pauses while the engine is thinking and while the browser tab is hidden, and its time is recorded with every attempt, a failed one too. After solving the panel says "Solved in 20 s" (one decimal under 10 s, whole seconds to a minute, then m:ss), and once the position has been solved more than once, "Best 12 s · solved 4 times" (the count includes the solve just made). The best time is the smallest of the solved attempts only: a faster solve becomes the best at once, so "Solved in 8 s" is followed by "Best 8 s"; a slower solve, or a failed attempt, leaves the earlier best. The Off / Stopwatch / Countdown control stays where J03 put it, below the opening heading, so a player can still turn it off or use a countdown. Decision Timing no longer preselects the stopwatch, since it is on everywhere (backend [#906](https://github.com/NathanZK/ChessEcho/issues/906)). **One source for the numbers (Agreed, PO-DEC-24, F189)**: "Failed", "Solved", "Solved in" and "Best" all come from the user's recorded attempts, so they cannot disagree; spaced repetition keeps its own scheduling events. Backend [#906](https://github.com/NathanZK/ChessEcho/issues/906).
- **Entry-point parity**: Exploration is the same from J01, J02 and J06–J08. Only the final return destination differs, as defined by each source journey: for example, practice opened directly from Practice Puzzles (J02) is a queue with "Prev Puzzle" / "Next Puzzle" and "Prev Weakness" / "Next Weakness" and no Exit on the solved puzzle, while a queue opened from the Weakness Library (J01) ends with "Done" and Exit returns there.
- **Counter in Play Both Sides (Agreed)**: The counter counts every move of the line, White's and Black's, because the user plays both.
- **Attempt counts**: Signed-in users practising a puzzle backed by their own games see "Your submitted answers to this puzzle." with Solved and Failed counts. A solve adds a Solved; a miss (a wrong move or the game move) adds a Failed; exploration moves do not count. While counts load, "Loading your attempt counts..." shows; if they cannot load, "Your attempt counts are unavailable." with "Retry counts"; an answer that fails to record shows "This answer could not be recorded…" or "Could not confirm this answer was recorded." with "Retry answer". Misses also decide where a puzzle goes in the Practice Puzzles queue (J02).
- **What counts as a miss (Agreed)**: A wrong move, your game's move ("Recurring Weakness Detected!", whether or not you then explore it), a Countdown that reaches "Time's up" (even if you then solve), and a solve after pressing Hint. A miss stays a miss if you then solve on "Try again". In Practice Puzzles a missed puzzle comes back at the end of its weakness, and scheduling treats it as missed (#888). *Changes from today*: a hint-assisted or timed-out solve records a plain solve.
- **No engine label (Agreed)**: No engine name or depth is shown anywhere in practice or exploration, including vs ChessProbe, whose replies are labelled "ChessProbe" (as today in exploration).
- **Loading, empty, and error states**: "Loading Practice Puzzles..." while puzzles load; on failure "We couldn't load your puzzles. Please try again." with "Retry". With no puzzles, the empty states of the journey that opened practice apply (J02: "Import your games to start practising." when no games are imported, "No weaknesses to practise yet." otherwise). "Evaluating move..." while a move is evaluated, with "Evaluating…" over the board (also during line exploration); on failure "Move Evaluation Failed" with "Retry evaluation". "ChessProbe is choosing a response..." while ChessProbe's reply loads. *Changes from today*: a failed ChessProbe reply shows a message with "Retry" (today nothing is shown; finding F25); in Challenge Mode, no strong candidates shows "No strong candidates found for this position." (today "Find up to 0 strong candidate moves."; finding F24) and a failed candidate request shows "Failed to load candidates." (today nothing; finding F25).
- **Guest**: A guest who imported games can solve and explore; there are no attempt counts, and a timed solve is not recorded ("Select a connected Chess.com account before recording this attempt."). A visitor with no account and no imported games sees the no-account state of section 2: "Sign in to see your positions." with **Sign in** beside **Go to Import** (PO-DEC-18, applied to Practice Puzzles in #956).
- **Status (Agreed)**: Confirmed by the product owner in the #851 walkthrough. Items marked *New* or *Changes from today* differ from today's behavior and are fixes for this issue.

### 2.4 My Games: Game Analysis (J04)
*User goal: See which of my games are worth reviewing, analyse one when I choose, and look at its mistakes move by move.*

```mermaid
flowchart TD
    G1["Header: My Games"] --> G2{{"Games?"}}
    G2 -->|"None"| G3["'No games yet.'<br/>with 'Import Games'"]
    G2 -->|"Yes"| G4["Game cards, speed tabs"]
    G4 -->|"Not analysed: 'Analyze'"| G5["Analysis page opens at once:<br/>'Analysing your game… 12 of 40 moves'"]
    G5 -->|"First mistake found"| G9["It opens in the move detail;<br/>more mistakes keep arriving"]
    G9 -->|"All moves analysed"| G6["Analysis page"]
    G5 -->|"Capacity reached"| G7["Banner; moves analysed so far"]
    G7 --> G6
    G4 -->|"Analysed: 'View analysis'"| G6
    G6 -->|"Move threshold slider"| G6
    G6 -->|"Pick a move"| G8["Move detail: board with the move<br/>highlighted and ?! / ? / ??"]
    G8 -->|"Practice this mistake"| P["Shared practice board (J03)"]
    G8 -->|"Similar position: Practice"| P
    P -->|"Back to My Games"| G6
```

**Key Interaction Details (J04):**
- **The engine is busy (Agreed, F172)**: When analysing a game is refused because the engine is at capacity, the page says "The engine is busy. Showing the moves evaluated so far. Try again in a few seconds." with a **Try again** button, enabled after the 5 seconds the server asks for (`Retry-After`). No engine name appears in any message, as on every page. *Changes from today*: "Stockfish analysis capacity reached; displaying available move evaluations." with no way to try again.
- **List (Agreed)**: Heading "My Games" in the shared page container (F27), speed tabs (All, Bullet, Blitz, Rapid, Classical) and "Import Games". No engine name anywhere on the page (F46). *Changes from today*: the description says "…analyze with Stockfish…".
- **Cards and grid (Agreed)**: The game cards are the shared board card (see "Every tab"), not a card of their own: the board preview, header, stats and an actions area, extended with this page's actions. The games sit in the same responsive grid as the Weakness Library, Exact-Position Analysis and Decision Timing (1 column, 2 from medium widths, 3 from wide), and the page uses the same shared loading, empty, error and "Load more" states as they do. Each card has a "View game" link to Chess.com, the same words as elsewhere (F109, F110). *Changes from today*: a card and grid of its own, and a small "View on Chess.com" link that appears only when the game's id can be turned into a Chess.com address.
- **Game card (Agreed)**: Board preview, speed, result, date, players, "View game", and the opening name and number of moves read from the game itself (no engine). Before analysis the card says "Not analysed yet" with "Analyze"; after analysis it shows your mistakes and blunders (for example "2 mistakes · 1 blunder") and "View analysis", which opens the stored analysis without analysing again. *Changes from today*: every card shows only "Analyze", with no counts or opening (F47; backend #889).
- **Analysing (Agreed)**: Analysis starts only when you press "Analyze"; nothing is analysed in advance. The analysis page opens at once with a progress bar, for example "Analysing your game… 12 of 40 moves", and the card shows the same while you are away. Each mistake appears as soon as its move is analysed, and the first one opens in the move detail by itself; you can read, filter and practise while the rest arrive. The analysis itself has no settings: every move's real loss and think time are stored, and the threshold slider only filters what you see. The one choice made when you press "Analyze" is for which moves similar positions are found (see "Similar positions when you analyse"). *Changes from today*: one request that returns only when every position is analysed, with a blank page until then (F48; backend #889).
- **Leaving or reloading (Agreed)**: Analysis keeps running on the server. The card shows "Analysing… 12 of 40 moves", and opening the game, or reloading, shows the progress bar and the mistakes found so far (#889).
- **Stopped part-way (Agreed)**: If capacity runs out or the analysis stops, the card says "Partly analysed · 18 of 40 moves" with "Continue analysis" and "View analysis", and the page shows the moves analysed so far with a banner and "Continue analysis", which analyses only the missing moves. *Changes from earlier docs*: there is no "Analyze Game" button inside the analysis page and no automatic countdown retry (F52).
- **Several games (Agreed)**: Pressing "Analyze" on another game while one is running queues it: its card shows "Waiting…" and it starts when the first finishes. Either game can be opened meanwhile (#889).
- **No mistakes (Agreed)**: When nothing passes the threshold, the list says so, for example "No mistakes at 1.50 pawns (Blunder).", with "Show inaccuracies", which sets the slider to 0.30. A game with nothing at 0.30 or more says "No inaccuracies, mistakes or blunders in this game."
- **Guests (Agreed)**: A guest who imported games by username sees and analyses them the same way, with progress and results; nothing is saved to an account. *Changes from today*: opening a game asks a guest to connect an account (F55; backend #889). *A deliberate change from today (PO-DEC-20, F185)*: guests get 401 on game analysis now; analysing a game by username, with an access token, is added on purpose (backend [#889](https://github.com/NathanZK/ChessEcho/issues/889)).
- **Many games (Agreed)**: Games are ordered by date played, newest first, with "Load more games" at the bottom fetching the next 50. *Changes from today*: only the first 50 games load (F56).
- **Loss names (Agreed)**: Losses are named by band everywhere: Inaccuracy (0.30–0.80 pawns), Mistake (0.80–1.50), Blunder (1.50+), the same names as the Weakness Library rates (J01).
- **Threshold slider (Agreed)**: "Eval Loss Threshold" is a slider whose label names the band as you move it (0.5 shows "Inaccuracy", 1.25 "Mistake", 2.5 "Blunder"). *Changes from today*: only the number in pawns is shown.
- **Move list (Agreed)**: Each move shows its loss with its band (for example "-1.25 · Mistake") and its think time in seconds ("12 s"), adding "Significant" or "Critical" only when it applies, the names Decision Timing uses. No raw labels such as "NO_CONCERN" or "(WHITE)". *Changes from today*: the loss has no band and the raw think-time severity is printed (F49).
- **Find similar positions (Agreed, F132)**: A "Find similar positions" button on the selected move opens Similar Positions (J07) with that position, and "Back to My Games" returns to the same move. The Structural and Dynamic sections below remain for a quick look at the move.
- **Move detail board (Agreed)**: The board shows the move you played: the position after it, with its from and to squares highlighted and ?!, ? or ?? on the destination square, coloured by band. *Changes from today*: the position before the move, with nothing marked, and rank labels overlapping the pieces (F50).
- **Layout (Agreed)**: The analysis page uses the practice workspace: the same large board on the left (the practice board area, 680 px at 1440×900) and, in place of the practice card, the analysis panel on the right (game, threshold slider, move list, the selected move and its similar positions). The board is the one shared board component, so people can study a move on a large board, and it shows the played move marked by band as above. *Changes from today*: a small board inside the move detail and a page of its own (F100).
  - **What is shared with practice and what is not**: Shared: the workspace layout (extracted from the practice view into one component), the eval bar (`EvalBar`), and the read-only board with square highlights. New for both: the move marker (highlighted squares and the ?!, ? or ?? glyph). Not shared: the interactive practice board (`ChessBoardArea`: target move, attempts, hints, continuations) and the feedback and notation panels; only its toolbar (flip, step) is reused (F108).
  - **Sidebar (Agreed)**: The sidebar is about 443 px wide, so it has two parts switched by tabs, "Moves" (threshold slider, list and move detail) and "Similar" (the Structural and Dynamic sections), instead of stacking everything (F103).
  - **Stepping (Agreed)**: "Previous mistake" and "Next mistake" buttons, and the ← and → keys, move between the listed mistakes. A "Whole game" switch lists and steps through every move, since every move is analysed (F104).
  - **Eval bar and best move (Agreed)**: The eval bar shows the evaluation after the move you played. A "Show best move" switch draws an arrow for the best move (F105).
  - **Orientation (Agreed)**: The board faces your side, with a flip button (F105).
  - **Reading while it arrives (Agreed)**: While the analysis runs, new moves never change your selection or move the list; a quiet note says "2 new moves" (F106).
  - **Reload and return (Agreed)**: Reloading, or coming back from practice, returns to the same game and the same move (F106).
  - **Moves without data (Agreed)**: A move with no evaluation shows "Not evaluated", and one with no clock shows no think time, instead of a blank or an invented band (F107).
  - **Opening at a move (Agreed)**: A game can be opened at a given move, for example from an "Analyze" link on a game in Exact-Position Analysis (F107; the link itself is still proposed, F96).
  - **Left out for now**: "Try another move" (playing a different move from a mistake through the J03 exploration).
- **Similar positions count (Agreed)**: Each similar-positions search, Structural and Dynamic, has its own count, chosen from a menu of 5, 10 and 20 (5 when it opens); choosing another value (for example 10 Structural) fetches that many for that type, and the choice is remembered. *Changes from today*: the count is fixed at 5 in the page (F101; the backend already accepts 1 to 100).
- **Similar positions when you analyse (Agreed, F102)**: Pressing "Analyze" also decides for which moves similar positions (Structural and Dynamic) are found: only moves that lose at least the threshold chosen there, so a quick pass for blunders only does not look up every inaccuracy. The game is analysed in full whatever the threshold. *Changes from today*: nothing is found in advance; a search runs only when you open one for the move you are on.
  - **One click by default**: A line above the game list, "Similar positions: Mistakes and worse · 5 structural · 5 dynamic", with a "Change" link, applies to every "Analyze" on the page. "Change" opens "Find similar positions for" (Inaccuracies and worse, Mistakes and worse, Blunders only) and the counts for "Structural results" and "Dynamic results" (5, 10 or 20, 5 to begin with). Pressing "Analyze" alone uses what the line shows.
  - **One threshold**: The level chosen there is also the threshold slider's starting level on the analysis page, in the same band names. Lowering the slider later lists more moves, and a newly listed move finds its similar positions when you open it.
  - **A cap**: At most the 10 costliest moves are searched, and the page says so ("Searching the 10 costliest of 23 moves"); the others are searched when you open them.
  - **Visible results**: A move in the list shows "Structural 5 · Dynamic 3" once its positions are found, so you can see which mistakes repeat across your games.
  - **Who does the work**: The page requests them once the analysis requested in that visit has stopped, as many at a time as the backend's similarity limits allow, using the existing similarity cache; no backend change is needed (the analysis job doing it is a possible later change under #889). Searching as each move is analysed was dropped so that searches never compete with the analysis for the engine (product owner, 2026-12-04, #956).
- **Decision timing filter (Agreed)**: Chips "All", "Significant" and "Critical", the names Decision Timing uses. *Changes from today*: All, Minor, Significant, Critical, None.
- **Best move (Agreed)**: The move detail shows "Best move: Bb5", adding its evaluation only when there is one, with no placeholder and no "engine" wording. *Changes from today*: "Best engine move: Bb5 (-)" (F51).
- **Similar positions and practice**: "Search Structural Similarities" and "Search Dynamic Similarities" list similar positions from your other games, each with "Practice". "Practice this mistake" and a similar position's "Practice" open the shared practice board (J03); "Back to My Games" returns to the same game and move (as today).
- **Status**: Agreed with the product owner in the #851 walkthrough.

### 2.5 Game Import (J05)
*User goal: Bring my Chess.com games into ChessProbe so my weaknesses can be found.*

Guests and signed-in users take the same steps; only the first form differs.

```mermaid
flowchart TD
    I1["Open Import"] --> I2{{"Signed in?"}}

    I2 -->|"No"| I3["Type a Chess.com<br/> username"]
    I2 -->|"Yes"| I4["Username of the connected<br/> account, or connect one"]

    I3 --> I5["Pick game types, colour<br/> and period"]
    I4 --> I5

    I5 --> I6["Start Import"]
    I6 --> I7["Waiting to start,<br/> then Importing games"]

    I7 --> I8{{"Outcome?"}}
    I8 -->|"Finished"| I9["Games imported and<br/> already imported counts"]
    I8 -->|"Failed"| I10["Failure message<br/> and Retry"]

    I9 --> I11["Fetch weaknesses"]
    I11 --> I12["Weakness Library"]
```

**What Import does (Agreed):**
- **Import prepares the games for search (Agreed, F134).** Import brings the games in, extracts their positions and prepares them for similar-position search: the dynamic tokens (a short engine search per position, saved once made) are queued in the background as soon as the import finishes, without holding the import up. The static tokens need no engine and are unchanged. It does no evaluation analysis, so the page has no "Analyze imported positions" button and no "Analysis complete" message. When the import has finished, one quiet line shows the preparation while it runs: "Getting your games ready for similar-position search: 120 of 300 positions." *Changes from today*: nothing is prepared at import; the dynamic tokens are queued only inside the analysis job (backend [#908](https://github.com/NathanZK/ChessEcho/issues/908)).
- **After the import (Agreed):** one button, "Fetch weaknesses", opens the Weakness Library and does nothing else. It starts no cluster build: the Library already offers "Build clusters" and counts the new games (PO-DEC-10). There is no "Practice Puzzles" button, because practice has nothing to show until weaknesses exist.
- **Where analysis starts (Agreed):** from an "Analyze my games" button, on the Exact-Position Analysis page (header "Explore / Tools") and on the Weakness Library. Both show the same shared control, so the wording and behavior are identical, and both start the same analysis for the account (guests by username). Import never starts it. Exact-Position Analysis has three empty states by cause: no games ("Import your games to start."), games but no analysis ("Your games haven't been analysed yet." with "Analyze my games"), and analysed but nothing matches the filters (today's "No Recurring Weaknesses Found" with "Clear filters"). The Weakness Library with games but no analysis says "Your games need analysing before weaknesses can be found." with the same button (F73, F74).
- **Analysis progress (Agreed):** "Analysing your games… 120 of 300 positions", with positions appearing as they are found. It keeps running if you leave or reload, and the page reads progress from the server, not from the browser session (F75). The "Stockfish Engine Analysis Active" banner goes (F58).
- **New games (Agreed):** after an analysis, "12 new games since the last analysis." with "Analyze new games" (like the Weakness Library's rebuild notice) (F76).
- **Stopped (Agreed):** an analysis that stops part-way says "Analysis stopped." with "Continue", which analyses only what is left (F77).
- **Page copy (Agreed):** the page title is "Import". There is no breadcrumb ("ChessProbe / Data Ingestion / Game Importer"): it appears only on this page, and no page has one. There is no engine name anywhere, no "FEN hashes" line, and no job codes (QUEUED, PROCESSING, COMPLETED). The status uses plain words: "Waiting to start", "Importing games", "Import finished", "Import failed".
- **Period (Agreed):** shortcuts "Last 1 month", "Last 3 months", "Last 6 months", "Last 12 months" and "All time" sit beside the custom date range. "Last 3 months" is selected when the page opens.
- **Type:** the page follows the shared layout, type scale and fonts (F28, F29, F63, F70, F71), as every other tab does.
- **Username (Agreed):** Chess.com is asked whether the player exists before "Connected" shows and before a guest import starts. If there is none, the page says "Chess.com has no player called carlsen." and nothing is created. Today only the name's shape is checked, so any well-formed name shows as connected (F64; backend [#896](https://github.com/NathanZK/ChessEcho/issues/896)).
- **Signed-in users (Agreed):** they import only their connected account. The page shows its name as fixed text instead of a box to type in; "Disconnect" is the way to change it, and with no connected account the user connects one first. At most one active import per account (F67, F69); a second request adopts the running one, see below (F167).
- **A running import is adopted (Agreed, PO-DEC-01, F167)**: When an import is already running for the account, a second request, from a guest or from a signed-in user connected to it, follows that import instead of failing: "An import for this account is already running (last 3 months). Your games will appear here when it finishes." with its progress, and "Fetch weaknesses" when it ends. The adopted import keeps its starter's period and speeds; press Import again afterwards for a different range. No second job is created, and a guest can follow a signed-in user's import by its id. Connecting an account that a guest already imported shows those games at once, with no re-import. Backend [#910](https://github.com/NathanZK/ChessEcho/issues/910). *Changes from today*: a 409 "An import is already running for this account." with no progress.
- **Disconnect (Agreed, F166)**: "Disconnect" only unlinks the account: the account and its games stay stored, and the page says "Disconnected. Your games stay saved. Connect again to see them." Every page then shows its own no-account line ("Connect your Chess.com account on the Import page to see your positions.", with "Go to Import"), including Progress ("... to see your progress."); a practice view in progress returns to its start with nothing left over; an import or analysis that was running carries on in the background, and connecting the account again shows "An import for this account is already running." while it does. Connecting the same name again shows its games at once.
- **No games (Agreed):** when the import finds no games for the name, types and period, the page says "No games found for carlsen in the last 3 months." with the period shortcuts to widen it, and offers no "Fetch weaknesses". This is a different state from "Import finished" (F65; backend #896).
- **Failure (Agreed):** a failed import shows one plain sentence, for example "Chess.com didn't answer. Try again in a few minutes.", with **Retry**. No exception text or internal codes are shown (F66; backend #896).
- **Leaving or reloading (Agreed):** the import carries on; the same browser picks it up again on return and reload. Another device does not show it. Fine before deployment.
- **Lost connection (Agreed):** if checking the import fails, the page keeps trying quietly and shows "Reconnecting…". After about a minute it says "Can't reach ChessProbe right now" with **Try again**, and never asks for a refresh (F68).
- **While it runs:** the app checks the job every 2 seconds until it finishes or fails; the Start button reads "Import Job Active..." and stays disabled meanwhile.
- **Header badge (Agreed, F199):** while an import or an account analysis runs, the "Import Games" header tab carries a short live badge on every page: "Importing games", with the count of games looked at once there is one (the server sends no total), and "Analysing 40%" for an analysis, both in one badge when they run together. It goes when the job finishes, fails or stops, and at sign-out.
- **Streaming:** games are read from Chess.com's public archives in memory, with nothing written to disk.

---

### 2.6 Progress (J13)
*User goal: See whether I am improving on the weaknesses I practise.*

- **A header tab (Agreed)**: "Progress" is a tab in the header. It replaces the "View Progress" button on cards (F83, F98).
- **Sign in (Agreed)**: Progress belongs to a signed-in account. A guest opening the tab sees "Sign in to see your progress." with "Sign in" and "Register" (today: "Sign in to view progress" inside the per-position page, F99).
- **How it is tracked (Agreed)**: As exact-position progress is tracked today: a baseline from games played before your first solved puzzle, and an interval from each later solved puzzle; only games played after you practised count, and undated games are excluded and reported. Practising a cluster means a solved puzzle on any of its member positions; what is measured afterwards is every later occurrence of any member position. Cluster rates count evaluated occurrences only and exact-position rates count every occurrence, good moves included; the pages must not compare them (F98, F115, PO-DEC-14).
- **No cluster identity (Agreed)**: A cluster's progress is derived over the members of its current cluster set, so the baseline and every interval cover the same positions. A rebuild that changes members changes both periods together, so it never reads as progress or regression, and no progress is lost (PO-DEC-09; backend [#903](https://github.com/NathanZK/ChessEcho/issues/903)).
- **The rate (Agreed)**: The headline is the share of occurrences in the most severe band the weakness has ever had: Blunder; if it never had a blunder, Mistake; if never a mistake, Inaccuracy. The same band is used before and now, so the two rates compare. There is no minimum number of games: the trend comes from the rate before and after, and the games measured are shown beside it (F115).
- **The tab (Agreed)**: One row per practised weakness: its type and rank ("Dynamic weakness 1"), the headline rate then and now ("Blunder rate 40% → 20%"), the trend (Improving, Steady or Worse) and the games measured, biggest change first. A row opens a graph of the intervals like the exact-position progress view (a baseline panel, the latest interval, a chart and the assessment), with "Back to Progress". A second section, "Exact positions", lists the exact positions you have practised the same way (backend [#904](https://github.com/NathanZK/ChessEcho/issues/904)). The trend (F158) is Steady when the rate changed by 10 percent or less (relative to the rate before), Improving or Worse beyond that, and "Too early to tell" when either side has fewer than 5 measured games; the rates and the graph still show. Backend [#903](https://github.com/NathanZK/ChessEcho/issues/903), [#904](https://github.com/NathanZK/ChessEcho/issues/904).
- **Loading, empty and error states (Agreed, F169)**: "Loading your progress…" while it loads; "We couldn't load your progress." with **Retry**; with no connected account "Connect your Chess.com account on the Import page to see your progress." with "Go to Import"; with nothing practised yet "You haven't practised a weakness yet. Practise one in the Weakness Library to see your progress here." with "Go to Weakness Library"; a graph that fails to load says so with Retry.
- **Today**: the tab is built as above. The per-position view (a baseline panel, a latest-interval panel, a chart and a "Progress assessment" sentence) opens from an "Exact positions" row and still from an Exact-Position card.

---

## 3. Explore / Tools Journeys

### 3.1 Decision Review / Timing Practice (J06)
*User goal: Identify moves where excessive clock time was burned and practice making the decision under simulated time pressure.*

```mermaid
flowchart TD
    D1["Explore / Tools →<br/> Decision Timing"] --> D2["Browse Decision<br/> Blunders"]
    D2 --> D3{{"Action?"}}

    D3 -->|"Filter"| D4["Adjust Timing<br/> Filters"]
    D4 --> D2

    D3 -->|"Link"| D5["Open Game on<br/> Chess.com"]

    D3 -->|"Practice this<br/> decision"| D6["Mount Practice<br/> Shell"]

    D6 --> D7["Display Initial<br/> Position"]
    D7 --> D8["Make Practice<br/> Move"]
    D8 --> D9{{"Move Result?"}}

    D9 -->|"Incorrect"| D10["Show Mistake<br/> Feedback"]
    D10 --> D8

    D9 -->|"Correct"| D11["Green Feedback<br/> Banner"]
    D11 --> D12["Click<br/> Exit"]
    D12 --> D13["Restore Decision<br/> Timing"]
```

**Key Interaction Details (J06):**
- **Your own account (Agreed, F121, PO-DEC-19, F184)**: Decision Timing needs an account: a signed-in user sees only their connected account's decisions, and the server refuses a request for another account, as for the other private pages. There is no guest path: today the read takes only an account id and needs a session. A signed-out visitor sees "Sign in to see your positions." with **Sign in** beside **Go to Import** (PO-DEC-18). *Changes from today*: any signed-in user can read any account's decisions (backend [#905](https://github.com/NathanZK/ChessEcho/issues/905)); the earlier wording that guests search by username here is withdrawn.
- **Severity filter (Agreed)**: A menu of "Significant and above" (selected when the page opens), "Minor and above" and "Critical only". It means at least that band for each decision's own speed. *Changes from today*: "Critical", "Significant" and "Minor", each returning exactly one band, so Significant hides the Critical decisions, starting on Critical (F116; backend [#905](https://github.com/NathanZK/ChessEcho/issues/905)).
- **Speed filter (Agreed)**: Chips "All", "Bullet", "Blitz", "Rapid" and "Classical", with All selected when the page opens, as in My Games. With All, each decision is judged by its own speed. *Changes from today*: a speed menu that starts on Rapid, so Blitz and Bullet decisions stay hidden until it is changed (F117).
- **What the bands mean (Agreed)**: A line under the filters names the thresholds for the speeds shown, for example "Rapid: Significant from 60 s, Critical from 120 s"; with All it lists each speed. It comes from the one shared definition of the timing bands, which a test in CI checks against the backend (Bullet 5, 10, 20 s; Blitz 15, 30, 60 s; Rapid 30, 60, 120 s; Classical 60, 180, 300 s for Minor, Significant, Critical) (F118).
- **Order (Agreed)**: Most severe first, then longest relative to that speed's Critical threshold, so a Critical Bullet think is not buried under a slow-format think (F116; backend #905).
- **Cards (Agreed)**: The shared board card (see "Every tab"): the board, the clock time and its band in the shared names (Minor, Significant, Critical), the opponent, the date, a "View game" link to Chess.com (today "Game link unavailable" when the id cannot be turned into an address), "Find similar positions" and "Practice this decision". The page has no Grid/List toggle, no "Loaded: N positions" counter and no "TEMPO ANALYSIS" eyebrow (F119, F120).
- **Words (Agreed)**: "Decision time, not move quality." appears once, under the title, instead of twice. With nothing to show: "No long decisions found with these filters." with "Clear filters". Loading, load errors and the no-account message follow the Exact-Position wording (F120): "Loading your positions…", "We couldn't load your positions." with **Retry**, and "Connect your Chess.com account on the Import page to see your positions." with "Go to Import" (F169).
- **Practice and return**: "Practice this decision" opens the practice view with a stopwatch; "Back to Decision Timing" returns here with the filters and your place kept.
- **Stopwatch / Timer**: Practice shell provides optional countdown or stopwatch simulating original clock conditions.
- **Return Contract**: Restores `#long-decisions` view state, re-applying query parameters, selected occurrence, and scroll position.

### 3.2 Similar Positions Search & Practice (J07)
*User goal: Find the positions in my own games that look or play like a position I am looking at, and practise them.*

```mermaid
flowchart TD
    S0["'Find similar positions' on any<br/> position, or open the page"] --> S1["Similar Positions page,<br/> position filled in"]
    S1 --> S2{{"Side in FEN?"}}
    S2 -->|"No"| S3["Prompt Side<br/> to Move"]
    S3 --> S4["Search"]
    S2 -->|"Yes"| S4

    S4 --> S5{{"Mode?"}}
    S5 -->|"Structural"| S6["Rank by pawn structure<br/> and piece placement"]
    S5 -->|"Dynamic"| S7["Stored tokens, or the engine,<br/> for the position"]
    S7 -->|"Engine unavailable"| S8["Notice, Try again,<br/> Search by structure instead"]
    S7 -->|"Ready"| S9["Rank by how it plays out"]

    S6 --> S10["Result cards"]
    S9 --> S10
    S10 --> S11["Practice"]
    S11 --> S12["Shared practice view"]
    S12 --> S13["Back to Similar Positions"]
```

**Key Interaction Details (J07):**
- **Ways in (Agreed, F132)**: A "Find similar positions" button is on any position you are looking at: in the practice view from every entry (it is part of the common set in 2.3), on Exact-Position cards, on the Library's variations, on Decision Timing cards and in My Games on a move. It opens this page with that position filled in and the search run, and a single "Back to …" returns to where you were, at the same position. The page itself still takes any FEN and offers four starting positions (Italian Game, Sicilian Defense, French Defense, Queen's Gambit).
- **Words (Agreed, F129)**: The title is "Find similar positions". The "Target account" chip, "static pawn structures and piece relationship patterns", "Retrieval Error" and "Explore this position" are gone: the card action is "Practice" and the link "View game", as on every page. A line under the title says in plain words what Structural (similar pawn structure and piece placement) and Dynamic (positions that play out similarly, checked with the engine) mean.
- **Cards and layout (Agreed, F85, F109, F27)**: The shared board card in the shared grid and page container.
- **Plain slider (Agreed, F131)**: In Structural mode, "Match more on" with "Piece placement" at one end and "Pawn structure" at the other, no numbers, Balanced to begin with. *Changes from today*: "Structural similarity weight" with "Piece Placement (0.0)", "Balanced (0.6)" and "Pawn Structure (1.0)".
- **How many (Agreed, F130)**: A menu of 10 and 20, with 10 to begin with, remembered. This page is an explicit search, so it asks for more than the per-move glance in My Games (5, 10 or 20, 5 to begin with). *Changes from today*: 5 to 50, 20 to begin with.
- **Dynamic never becomes structural by itself (Agreed, F127, F128)**: Dynamic takes the position's tokens from its stored data when there is any (the same depth-10 data your games' positions are scored with, prepared at import, F134), and uses the engine only when it must. A value computed live is saved, so searching the same position again does no engine work (F135; backend [#907](https://github.com/NathanZK/ChessEcho/issues/907), [#908](https://github.com/NathanZK/ChessEcho/issues/908)). If the engine is needed and unavailable, the page says "We couldn't analyse this position right now." with "Try again" and "Search by structure instead", a button you press, never a silent switch. If only the check of the matches failed, the matches show with "These are ordered without the engine's check right now." and "Try again". This resolves PO-DEC-03. *Changes from today*: the page ignores the reason the search returns, so an engine failure reads as "No Similar Positions Found" and a degraded result looks normal. (The earlier docs said it falls back to a structural ranking; the code no longer does.)
- **Still getting ready (Agreed, F136)**: While your games are still being prepared, a dynamic search says "Dynamic search is still getting your games ready: 120 of 300 positions." instead of "No similar positions found", and shows the matches from the positions that are ready. Structural search works throughout. (My Games' Analyze is not involved: preparation is part of the import.)
- **Several occurrences (Agreed, F137)**: A result position you reached more than once has "Show all 3 times", the same expandable list as the Library and Exact-Position: date, the move you played, its band, and "View game", newest first. *Changes from today*: only the first occurrence is shown.
- **Same position (Agreed, F138)**: A match that is the very position searched is its own first line, "Same position, 2 times", ahead of the similar ones.
- **Round trip from anywhere (Agreed, F139)**: "Find similar positions" searches the position as it is on the board now, including partway through an exploration, and "Back to …" returns to that same position and state.
- **A reload keeps the position (Agreed, F140)**: The position being searched is in the link, so a reload, or following the link, shows the same position and re-runs the search.
- **The newest search wins (Agreed, F141)**: Changing mode, the slider or the count while a search runs shows "Searching…" with a spinner and dims the previous results; an older, slower answer never replaces a newer one, and the previous results stay visible meanwhile.
- **A position that cannot be searched (Agreed, F142)**: "That isn't a valid position.", "Add which side moves.", and for the starting position "The starting position is in every game, so it isn't searched."
- **Account changes (Agreed, F143)**: Signing out, disconnecting or switching account clears the results and the typed position.
- **States (Agreed, F133)**: With no account: "Connect your Chess.com account on the Import page to search your games." with "Go to Import"; guests search by username. A failed search: "We couldn't search your games. Try again." with "Retry". Nothing found: "No similar positions found for this position." Results and settings are kept when you come back from practice.
- **FEN validation**: Accepts 4-field or incomplete FEN strings. If the side to move is missing, the page asks for White or Black before searching.
- **Same position input as Explore a position (Agreed, F144, F145, F147, F149)**: The sample chips, the FEN box, the board preview, the side-to-move choice and the error wording are the shared position input described in 3.3. The preview shows the position before you search.

### 3.3 Explore a Position (J08)
*User goal: Paste a position or a game from an external study and practise it with engine evaluation.*

```mermaid
flowchart TD
    E1["Any tab"] --> E2["Explore / Tools,<br/> Explore a position"]
    E2 --> E3["Dialog opens:<br/> sample positions, FEN, PGN"]
    E3 --> E4{{"Input?"}}
    E4 -->|"Sample or FEN"| E5["Position input:<br/> board preview"]
    E4 -->|"PGN"| E6["Paste PGN,<br/> game loads at once"]
    E6 --> E7["Choose a move,<br/> last move to begin with"]
    E7 --> E5
    E5 --> E8{{"Side to move?"}}
    E8 -->|"Missing"| E9["White to move /<br/> Black to move"]
    E8 -->|"Given"| E10["Continue"]
    E9 --> E10
    E10 --> E11["Shared practice view"]
    E11 --> E12["Back to the page<br/> you came from"]
```

**Key Interaction Details (J08):**
- **Ways in**: Header "Explore / Tools" then "Explore a position", from any tab. Escape, "×" and a click outside close the dialog and change nothing.
- **Supplied position policy**: Governed by #662 AC9. The position is solved as a puzzle with move evaluation and blunder rollback. Recurrence badges are hidden (`isWeaknessBacked: false`). The practice view is the shared one (2.3), so it has the same actions as every other entry (F122, F123, F125, F126).
- **Sample positions (Agreed, F145)**: The dialog offers the same four sample chips as Similar Positions (Italian Game, Sicilian Defense, French Defense, Queen's Gambit), from one shared list. A chip fills the position. *Changes from today*: the dialog starts empty.
- **One position input (Agreed, F144, F149)**: Explore a position and Similar Positions use one shared position input: the sample chips, the FEN box, the board preview, the side-to-move choice and the plain error wording. Neither page builds its own. `sharedStyleRules.test.ts` blocks a second FEN box.
- **Board preview (Agreed, F144)**: As soon as the FEN is valid, a board shows that position beside the box, so you see what you are about to explore or search before you press the button. Typing an invalid FEN removes the preview and shows the error. *Changes from today*: nothing is shown until you press the button.
- **Board editing (Agreed, first version, F146)**: The preview board is editable, here and on Similar Positions, from the shared position input. A piece tray (six white and six black pieces and "Remove piece") sits beside the board. Pick a piece and click a square to place it; click a piece and then another square to move it; pick "Remove piece" and click a square, or drag a piece off the board, to remove it. Dragging a piece to a square moves it as well. Every edit rewrites the FEN box, and editing the FEN box redraws the board. "White to move" and "Black to move" are always shown, the chosen one marked, and change the FEN's side. Edits do not need to be legal moves. A castling right that no longer matches the king and rook is dropped, and the en passant square is cleared, so the FEN stays valid; castling rights are otherwise changed in the FEN box. A position the edits make impossible is refused by the same messages as a typed one (F150, F149). Squares expose the piece they hold (`data-piece`) so the tests read the board, not pixels.
- **Side to move (Agreed, F142, F147)**: A FEN with no side to move keeps the preview and shows "Add which side moves." with "White to move" and "Black to move" buttons. Choosing one adds it and continues. *Changes from today*: the dialog prints "Active color missing. Choose who is to move" and offers no choice.
- **PGN loads at once (Agreed, F148)**: Pasting a game shows its moves in the "Choose a position" list straight away, with the last move chosen, and the board preview follows the choice. "Load PGN" is removed. *Changes from today*: a "Load PGN" press first, "Start" chosen.
- **Plain errors (Agreed, F149)**: One set of words on both tabs and on Similar Positions: "That isn't a valid position.", "Add which side moves.", "That PGN can't be read. Check the moves.", "Paste one game only.", "Paste the main line only, without variations." *Changes from today*: the raw `chess.js` message for a FEN and a different set for a PGN.
- **Impossible and finished positions (Agreed, F150)**: The shared position input refuses a position the game cannot reach, "That position can't occur: the side not to move is in check.", and one with no move left, "This position is already over (checkmate)." or "(stalemate).". A missing king keeps its message. Kings only is allowed. Similar Positions uses the same checks. *Changes from today*: all of these open the practice view with nothing to play.
- **A reload keeps the position (Agreed, F151)**: The explored position is in the link, as on Similar Positions (F140), so a reload or following the link restores it. "Back to …" still returns to the tab the dialog was first opened from.
- **A second exploration (Agreed, F152)**: Opening the dialog during an exploration replaces the position; "Back to …" still returns to the tab where Explore was first opened (exiting an exploration returns to the solved position, F123; R06). *Changes from today*: they land on Practice Puzzles.
- **PGN limits (Agreed, F153)**: A `[SetUp]`/`[FEN]` header starts from that position; comments, notes and the result token are ignored; a long game lists every move. A Chess960 game says "Only standard chess is supported." and a game with no moves "That PGN has no moves."
- **Keyboard (Agreed, F154)**: Focus starts in the FEN box, stays inside the dialog while it is open and returns to the "Explore / Tools" button when it closes. The other dialogs have the same gap and are recorded apart (F155).
- **Already right (guarded, F156)**: Black to move starts with Black to play; a signed-out visitor can explore; an engine failure on a move shows "Move Evaluation Failed" and Retry recovers.
- **Return destination (Agreed, F123)**: "Back to …" returns to the tab you were on when you opened the dialog. Exiting an exploration returns to the solved position, as from every entry. Fonts: the FEN and PGN boxes are monospace, which is allowed for data.

---

### 3.4 Exact-Position Analysis (J09)
*User goal: See the exact positions where I keep making the same mistake, and practise them.* Reached from header "Explore / Tools → Exact-Position Analysis". Analysis starts here too: see 2.5 ("Analyze my games", progress, new games, stopped).

- **Names (Agreed)**: Evaluation loss uses one set of names on every page: Inaccuracy (0.30–0.80 pawns), Mistake (0.80–1.50) and Blunder (1.50+). Timing uses the names Decision Timing already uses: Minor, Significant and Critical. No other words for either (F78, F79).
- **Threshold filter (Agreed)**: Three choices, "Inaccuracy (0.30+ pawns)", "Mistake (0.80+ pawns)" and "Blunder (1.50+ pawns)", with Mistake selected when the page opens. *Changes from today*: "Strict", "Moderate", "Standard", "Severe" and "Critical" at 0.3, 0.5, 0.8, 1.2 and 2.0 pawns (F78).
- **Filters (Agreed)**: Colour, phase, speed, threshold and minimum mistakes all stay. "Min mistakes" reads "1", "3" and "5+" without "(All)", "(Habits only)" or "(Frequent)" (F80).
- **Phase and speed together (Agreed)**: With a phase and a speed chosen, every figure on a card covers the occurrences in that phase and that speed, and the minimum mistakes and the order use the same numbers. A position with no occurrence in both is not listed. The filters are sent to the server, which computes the figures. *Changes from today*: the browser filters, and the card shows the phase's figures for every speed (F9; backend [#902](https://github.com/NathanZK/ChessEcho/issues/902)).
- **Header (Agreed)**: The "Loaded Page: 20 positions" counter and the "training priority queue (fusing engine evaluation loss, habit recurrence, and recency)" sentence are removed (F81).
- **Cards (Agreed)**: Exact-Position uses the shared weakness card (see "Every tab"): the board, a badge ("Exact position"), the band of the average loss, the stats, and the results in your games ("Wins 5 · Draws 1 · Losses 4", "55.0% score rate · 10 eligible games"). Its own actions are "Practice", "Find similar positions" and "View Games (n)", which opens the same games list the Weakness Library's variations use. The Grid/List toggle is removed: there is one card layout (F84, F85).
- **View Progress (Agreed)**: "View Progress" is not a button on any card. Progress is a header tab of its own (2.6), where you see your progress without first finding a position (F83, F98).
- **Your decisions in source games**: not on the card. It suits a single position; an idea for the practice view when a puzzle is shown (J02), not decided.
- **Rates (Agreed)**: The rate on a card is for the chosen threshold and is named for it: "Mistake rate 40% (4 of 10)" with Mistake selected, "Blunder rate" with Blunder selected. *Changes from today*: always "Mistake Rate 40% (4x)", which now collides with the Mistake band (F88).
- **Order (Agreed)**: Most costly first: by average loss, ties by how often the position was reached, then a fixed order. The order does not change as you practise, so scrolling never skips or repeats a position. *Changes from today*: a priority that fuses loss, recurrence and recency and, for a signed-in user, your practice schedule (F89; backend [#899](https://github.com/NathanZK/ChessEcho/issues/899)).
- **Minimum mistakes (Agreed)**: 3 when the page opens. With few games the list can be empty, which the empty state explains (F80).
- **Empty (Agreed)**: With no positions for the filters, "No recurring weaknesses found with these filters." with "Clear filters" (the same words as the practice page), replacing "Reset Filters". The two empty states by cause for games not imported and not analysed are in 2.5 (F90).
- **Paging (Agreed)**: Positions load as you scroll, with a plain "Load more positions" button after the first 20. A page that fails to load shows its message with "Retry". There is no counter (F81, F91).
- **No connected account (Agreed)**: "Connect your Chess.com account on the Import page to see your positions." with "Go to Import". *Changes from today*: the text names an "Import Games tab" that is now "Import", and has no button (F92).
- **Loading and errors (Agreed)**: "Loading positions…" while they load. A failure shows "We couldn't load your positions." with "Retry" (F93).
- **Practice (Agreed)**: "Practice" on a card opens the practice view for that position. Exit returns here, and the button reads "Back to Exact-Position Analysis" (today: "Back to Weaknesses") (F94).
- **Returning (Agreed)**: Coming back from practice keeps your filters and your place in the list, as Decision Timing does; a reload resets them, as on the practice page (F95).
- **Games list (Agreed)**: "View Games (n)" opens the same list the Weakness Library's variations use: one Chess.com link per game, labelled "View game". The "Analyze on 6chess" link is removed (F96). Each game also has "Analyze" (or "View analysis" when it is already analysed), which opens that game in My Games (J04) at that move, so it is analysed in ChessProbe itself. Pressing it counts as pressing "Analyze", with the similar-positions settings shown above the games list, so analysis still starts only when you ask. The same link is on each row of the Library variations' "Show all" (F96; the game id comes from [#901](https://github.com/NathanZK/ChessEcho/issues/901) and [#886](https://github.com/NathanZK/ChessEcho/issues/886)).
- **Every time you played it (Agreed)**: Every occurrence counts in the rates, good moves included, and a position that is shown always lists all of them: "Show all 12 times" expands the card into each time, newest first, with the date, the move you played, its band (Played well, Inaccuracy, Mistake or Blunder) and a "View game" link. The card says "Last played 3 days ago". The threshold decides which positions appear and what counts as a mistake in the rate; it never hides a good move inside a position that is shown. *Changes from today*: the "Your Decisions in Source Games" list holds only moves at or above the threshold, "last seen" is not shown, and good moves are only in the denominator (F97; backend [#901](https://github.com/NathanZK/ChessEcho/issues/901)). The expandable list is one shared component with the Weakness Library's variations (see "Every tab").
- **Colours (Agreed, F157)**: A position's small board and each row of "Show all" use the Library's ramp (red Blunder, orange Mistake, yellow Inaccuracy, green Played well, the name written beside it). The position takes the colour of its most severe band, never its latest, so one rule holds on every page; the rows show each time's own band, and improvement is shown on the Progress tab.

---

## 4. Account Journeys

### 4.1 Session Bootstrap, Registration, and Login Lifecycle (J10, J11, J12)
*User goal: Maintain seamless guest access while providing optional secure user registration, session persistence, and clean sign-out.*

```mermaid
flowchart TD
    A1["User Opens<br/> Application"] --> A2["Client Dispatches<br/> GET /api/me"]
    A2 --> A3{{"Status?"}}

    A3 -->|"401"| A4["Initialize Guest<br/> Mode"]
    A3 -->|"200"| A5["Initialize<br/> Authenticated Mode"]
    A3 -->|"Error"| A6["Show Offline<br/> Banner"]

    A4 --> A7{{"User Action?"}}

    A7 -->|"Register"| A8["Navigate to<br/> /register"]
    A8 --> A9["Submit Registration<br/> Form"]
    A9 --> A10{{"Outcome?"}}
    A10 -->|"409"| A11["Show Conflict<br/> Error"]
    A10 -->|"200"| A12["Set Session<br/> Cookie"]

    A7 -->|"Sign In"| A13["Navigate to<br/> /login"]
    A13 --> A14["Submit Login<br/> Form"]
    A14 --> A15{{"Outcome?"}}
    A15 -->|"401"| A16["Show Invalid<br/> Credentials"]
    A15 -->|"200"| A12

    A12 --> A5

    A5 --> A17["Sliding Idle<br/> Window Active"]
    A17 --> A18{{"Session End?"}}

    A18 -->|"Sign out"| A19["POST<br/> /api/logout"]
    A19 --> A20["Revoke Session<br/> & Clear Cookie"]
    A20 --> A4

    A18 -->|"Inactivity"| A21["Server Returns<br/> 401"]
    A21 --> A4
```

**Key Security & Auth Details (J10/J11/J12):**
- **Guest State First**: Initial HTTP 401 on `GET /api/me` is not an error; it establishes guest session state and sets the readable double-submit `XSRF-TOKEN` cookie.
- **Credentials & Registration**: Canonical lowercased email, salted PBKDF2 hash, constant-time validation. Duplicate registrations return `409 REGISTRATION_CONFLICT`.
- **Session Duration**: HttpOnly Secure `CHESSPROBE_SESSION` cookie with sliding 30-minute inactivity timeout and 30-day absolute expiration cap. Explicit logout revokes the server session row immediately.

**Key Interaction Details (J10/J11/J12):**
- **Shared look (Agreed, F159)**: `/login` and `/register` use the shared type scale, the sans font for normal text (monospace only for data) and the shared card. *Changes from today*: monospace labels and body text, their own card markup and an arbitrary text size, which are 13 of the violations in the style baseline.
- **Back to where you were (Agreed, F160)**: Sign In and Register carry the tab you were on in the link (`/login?next=…`); after signing in you return to it. Only in-app routes are accepted, so a link cannot send you to another site. A direct visit lands on the Weakness Library, and a new account lands on Import, since nothing works without games, unless it came from a tab, the Weakness Library included (#956). *Changes from today*: always the default tab. Opening the app with no tab in the link lands on the Weakness Library (PO-DEC-25, F190); the last tab is not stored (F181).
- **Plain messages, one style (Agreed, F161)**: "Enter a valid email address.", "Use at least 8 characters.", "That email is already registered. Sign in instead." with a Sign in link, "Invalid email or password." and "Too many attempts. Wait a few minutes and try again." The page checks the form itself, with no browser bubbles, and never shows the server's field wording ("password: size must be between 8 and 200"). The password rule stays at 8 characters with no complexity rules (PO-DEC-07).
- **Already signed in (Agreed, F162)**: `/login` and `/register` send a signed-in user into the app. *Changes from today*: the form shows again.
- **Who is signed in (Agreed, F163)**: The header shows your email beside "Sign out", shortened with the full address as a tooltip, also with no Chess.com account connected. Backend [#909](https://github.com/NathanZK/ChessEcho/issues/909) (`GET /api/me` returns the email).
- **An expired session (Agreed, F164)**: A session that ends mid-use shows "You were signed out. Sign in to continue." with a Sign in link, and the page drops to guest mode. *Changes from today*: it changes silently.
- **Unreachable backend (Agreed, F165)**: A quiet line, "Can't reach ChessProbe right now.", with Sign In and Register still offered (PO-DEC-06).
- **Sign out and switching user on a shared computer (Agreed, F168)**: Signing out, or a different user signing in on the same browser, leaves nothing that identifies a person or their data: the username, the connected account, the running-job record, the practice position id, a typed-in position and the results of a search are all cleared. Only a preference that is not personal stays (PO-DEC-17, F181): sound, and the My Games and Similar Positions count menus (F101, F130). Filters and thresholds are not stored at all, because they reset on reload (F95, PO-DEC-02), and the last tab is the link, not stored. *Changes from today*: the colour filter, thresholds and last tab are stored. A guest's stored username is cleared when they sign in. *Changes from today*: the practice position id is not cleared. **The address too (PO-DEC-26, F191)**: signing out also removes the typed position and search from the address, so the link no longer carries them. The "You were signed out. Sign in to continue." notice is for an expired session only, never after a deliberate Sign out.
- **Signing out while something runs (Agreed, F173)**: Sign-out shows no progress and carries nothing over. An import, analysis or cluster build that was running carries on in the server. Signing in again and pressing Import follows the running import (F167); analysis and cluster builds show their progress again from the server, as after a reload.
- **Known gaps (Agreed, F165, F175)**: There is no password reset before deployment, because there is no email service, and there is no way to delete an account or its data; the app runs locally for now, so neither is built. Both are recorded here and revisited before a public launch.

---

## 5. Source-Specific Divergence & Behavioral Contracts

The practice view is one view for every entry (see 2.3: the same actions, the same timer, the same exploration), so this table lists only what still differs by where the position came from. J09 (Exact-Position Analysis) and J04 (My Games) enter the same view and return to their own pages.

| Dimension | J01 (Weaknesses) | J02 (Practice Catalog) | J06 (Decisions) | J07 (Similar Positions) | J08 (Supplied Position) |
|---|---|---|---|---|---|
| **Originating Route** | `#weaknesses` | Direct `#puzzles` tab | `#long-decisions` | `#similar-positions` | Header "Explore / Tools", "Explore a position" |
| **`activePuzzle.source`** | `'weakness'` | `'weakness'` / `'catalog'` | `'long-decision'` | `'similar'` | `'supplied'` |
| **Recurrence Badges Allowed?** | Only evidence the data supports; no synthetic numbers (F14) | Yes (`isWeaknessBacked: true`) | Only if $\ge 5$ blunders exist | Only if $\ge 5$ blunders exist | No (strictly hidden) |
| **Initial Target Move Pre-Defined?** | Yes (Engine PV Best Move) | Yes (Catalog Puzzle Move) | Yes (Calculated Best Move) | Yes (Candidate Engine PV) | No (Arbitrary FEN/PGN) |
| **Move Rollback on Blunder?** | Yes (Rolls back if $>0.80$ pawns loss) | Yes (Rolls back if $>0.80$ loss) | Yes (Rolls back if $>0.80$ loss) | Yes (Rolls back if $>0.80$ loss) | Yes (Dynamic eval rollback) |
| **Answer Secrecy Enforcement?** | Strict (Continuation hidden pre-move) | Strict (Continuation hidden pre-move) | Strict (Continuation hidden pre-move) | Strict (Continuation hidden pre-move) | Exempt (Engine PV visible) |
| **Exit Destination** | `#weaknesses` | `#puzzles` (Catalog view) | `#long-decisions` | `#similar-positions` | The tab Explore was first opened from (F152) |
| **Context Snapshot Restored?** | Cluster type (agreed: cluster type and filters) | Catalog filter selections | Filters, severity, timer | Query FEN & candidates | The explored position, kept in the link (F151) |

---

## 6. Product Owner Walkthrough: Key Challenge Points

This section highlights real-world user scenarios for product-owner review and decision:

### Scenario A: Disconnecting Account During Active Exploration
- **What happens:** If a user is practicing a weakness in Line Exploration and disconnects their Chess.com account in another tab/window:
  - `handleDisconnect` calls `clearAccountUiState()`.
  - The in-flight puzzle is cleared, and `longDecisionReturnSnapshotRef` is reset to null.
  - Another open tab drops the account at once and shows the no-account state on every page (the Import page offers Connect again); it is never left half connected (product owner, 2026-12-04, #956, replacing PO-DEC-29 and F194).

### Scenario B: The Dynamic Search Cannot Use the Engine
- **What happens (Agreed, PO-DEC-03, F127, F128):** When a dynamic search cannot get the engine's answer for the position, for example under heavy load or when the engine fails:
  - The page does not crash and does not show a modal.
  - It never switches to a structural search by itself. It says what happened in plain words and offers "Try again" and "Search by structure instead".
  - It uses stored analysis wherever it exists, so a position already analysed still searches.
  - Backend: [#907](https://github.com/NathanZK/ChessEcho/issues/907) reports why the search degraded.

### Scenario C: Playing a Blunder in an Explored Position
- **What happens (Resolved, J08, #662 AC9):** In J08 a user explores a typed-in position and plays a blunder to test a defense:
  - The position is a puzzle, so the move is evaluated, flagged and rolled back. This is the approved policy, and the registry records it as conforming.
  - Free play is "Continue Exploration" (J03) once the position is solved, with the same actions as from every other entry (F122).
  - The "Sandbox Mode" question is closed: there is no separate unconstrained mode.
