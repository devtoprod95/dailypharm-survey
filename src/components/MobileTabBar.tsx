import { useLocation, useNavigate } from 'react-router-dom';
import { useVisibleMenus } from '../lib/useVisibleMenus';

/** 모바일(md 미만) 하단 고정 탭 메뉴. 높이는 index.css 의 --tabbar-h 와 맞춘다. */
const MobileTabBar = () => {
    const navigate = useNavigate();
    const { pathname } = useLocation();
    const { menus } = useVisibleMenus();

    // /landing/store/* 같은 하위 경로도 상위 탭을 활성으로 본다.
    const isActive = (path: string) => pathname === path || pathname.startsWith(`${path}/`);

    return (
        <nav className="mobile-tabbar md:hidden fixed bottom-0 left-0 right-0 z-50 bg-white border-t border-gray-200">
            <div className="flex h-full">
                {menus.map((page) => {
                    const active = isActive(page.path);
                    return (
                        <button
                            key={page.path}
                            onClick={() => navigate(page.path)}
                            className={`flex-1 flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold ${active ? 'text-blue-600' : 'text-gray-500'}`}
                        >
                            <span className="[&>svg]:w-6 [&>svg]:h-6">{page.icon}</span>
                            {page.tabTitle ?? page.title}
                        </button>
                    );
                })}
            </div>
        </nav>
    );
};

export default MobileTabBar;
