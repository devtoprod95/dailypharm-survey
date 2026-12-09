import { useNavigate } from 'react-router-dom';
import { setAccessAuthed } from '../lib/accessAuth';
import { useVisibleMenus } from '../lib/useVisibleMenus';

/** 상단 헤더. 모바일에서는 로고만 보이고 메뉴는 하단 탭(MobileTabBar)으로 이동한다. */
const Header = () => {
    const navigate = useNavigate();
    const { menus, authed } = useVisibleMenus();

    return (
        <header className="bg-white border-b border-gray-100 sticky top-0 z-50">
            <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
                <div className="flex justify-between h-14 md:h-16 items-center">
                    {/* 로고 클릭 시 메인으로 새 창 이동 */}
                    <button
                        onClick={() => window.open('#/', '_blank')}
                        className="text-xl font-bold text-blue-600"
                    >
                        DailyPharm
                    </button>

                    {/* 데스크탑 메뉴 */}
                    <nav className="hidden md:flex space-x-8">
                        {menus.map((page) => (
                            <button
                                key={page.path}
                                onClick={() => navigate(page.path)}
                                className="text-sm font-medium text-gray-600 hover:text-blue-600"
                            >
                                {page.title}
                            </button>
                        ))}
                        {authed && (
                            <button
                                onClick={() => setAccessAuthed(false)}
                                className="text-sm font-medium text-red-500 hover:text-red-600"
                            >
                                로그아웃
                            </button>
                        )}
                    </nav>

                    {/* 모바일: 로그아웃만 우측 상단에 둔다 (메뉴는 하단 탭) */}
                    {authed && (
                        <button
                            onClick={() => setAccessAuthed(false)}
                            className="md:hidden text-sm font-medium text-red-500 px-2 py-1"
                        >
                            로그아웃
                        </button>
                    )}
                </div>
            </div>
        </header>
    );
};

export default Header;
