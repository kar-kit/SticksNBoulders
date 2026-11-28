/** Hash links go through "/" so they work from any public page, not only the home page. */
export const NAV = [
  { href: "/#how", label: "How it works" },
  { href: "/pricing", label: "Pricing" },
  { href: "/about", label: "About" },
] as const;
