/**
 * Mock-only: the Home states Joey can flip between with "Mock-up: preview
 * states" (or a link with ?state=...). Read by Home and by the tab bar, which
 * hides its unread dot when there is no unread feedback.
 */
export const HOME_STATES = ["normal", "no-coach", "no-feedback", "rest", "new", "loading"] as const;
export type HomeState = (typeof HOME_STATES)[number];

export const HOME_STATE_INFO: Record<HomeState, { label: string; note: string }> = {
  normal: { label: "Normal", note: "Coach, program, 2 new feedback, a session today" },
  "no-coach": { label: "No coach", note: "Only the Bodyweight tile" },
  "no-feedback": { label: "Coach, no feedback", note: "Feedback tile says Nothing new" },
  rest: { label: "Rest day", note: "Nothing prescribed today" },
  new: { label: "New athlete", note: "No sessions or best lifts yet" },
  loading: { label: "Loading", note: "Skeletons for graph, tiles and session" },
};

export function parseHomeState(value: string | null | undefined): HomeState {
  return (HOME_STATES as readonly string[]).includes(value ?? "") ? (value as HomeState) : "normal";
}

export interface HomeFlags {
  hasCoach: boolean;
  unread: number;
  prescribed: boolean;
  newAthlete: boolean;
  loading: boolean;
}

export function homeFlags(state: HomeState, unreadWhenAny: number): HomeFlags {
  switch (state) {
    case "no-coach":
      return { hasCoach: false, unread: 0, prescribed: true, newAthlete: false, loading: false };
    case "no-feedback":
      return { hasCoach: true, unread: 0, prescribed: true, newAthlete: false, loading: false };
    case "rest":
      return { hasCoach: true, unread: unreadWhenAny, prescribed: false, newAthlete: false, loading: false };
    case "new":
      return { hasCoach: false, unread: 0, prescribed: false, newAthlete: true, loading: false };
    case "loading":
      return { hasCoach: true, unread: 0, prescribed: true, newAthlete: false, loading: true };
    default:
      return { hasCoach: true, unread: unreadWhenAny, prescribed: true, newAthlete: false, loading: false };
  }
}
