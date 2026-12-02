import { cookies, headers } from "next/headers";
import { cookieName, tokenMatches } from "@/lib/session";
import App from "./ui/App";
import Locked from "./ui/Locked";

export const dynamic = "force-dynamic";

export default async function Page() {
  const host = (await headers()).get("host") ?? "";
  const session = (await cookies()).get(cookieName(host))?.value;
  return tokenMatches(session) ? <App /> : <Locked />;
}
