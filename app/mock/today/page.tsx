import { MockHome } from "./mock-home";

// Home reads ?state= (the preview states), so it is rendered per request.
export const dynamic = "force-dynamic";

export default function MockHomePage() {
  return <MockHome />;
}
