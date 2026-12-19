import Link from "next/link";
import { logout } from "@/app/actions";

const links = [
  { href: "/", label: "요약" },
  { href: "/calendar", label: "일정" },
  { href: "/notes", label: "주간 노트" },
  { href: "/research", label: "AI 리서치" },
  { href: "/analyst", label: "AI 애널리스트" },
  { href: "/portfolio", label: "포트폴리오" },
  { href: "/watchlist", label: "관심종목" },
  { href: "/macro", label: "매크로" },
  { href: "/energy", label: "에너지" },
  { href: "/ai", label: "AI/반도체" },
  { href: "/exports", label: "수출" },
  { href: "/sentiment", label: "심리" },
  { href: "/flows", label: "수급" },
  { href: "/news", label: "뉴스" },
  { href: "/disclosures", label: "공시" },
  { href: "/earnings", label: "실적 스크리닝" },
  { href: "/calls", label: "컨콜 후기" },
  { href: "/reports", label: "리포트" },
];

export function Nav() {
  return (
    <header className="border-b border-zinc-200 dark:border-zinc-800">
      <nav className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
        <Link href="/" className="font-semibold">
          삐딱인베스팅
        </Link>
        {links.map((l) => (
          <Link key={l.href} href={l.href} className="text-sm text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-50">
            {l.label}
          </Link>
        ))}
        {process.env.SITE_PASSWORD && (
          <form action={logout} className="ml-auto">
            <button className="text-xs text-zinc-400 hover:text-zinc-600">로그아웃</button>
          </form>
        )}
      </nav>
    </header>
  );
}
