import { useEffect, useRef, useState } from "react";
import { Navigate, Routes, Route, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { getToken, getUserInfo, loginWithWca, logout } from "./utils/wcaAuth";
import { consumeLogin, LOGIN_PATH, startLogin } from "./utils/loginState";
import QueryPage from "./pages/QueryPage/QueryPage";
import RelationsPage from "./pages/RelationsPage/RelationsPage";
import AchievementsPage from "./pages/AchievementsPage/AchievementsPage";
import BestEverRanksPage from "./pages/BestEverRanksPage/BestEverRanksPage";
import StatisticsPage from "./pages/StatisticsPage/StatisticsPage";
import PersonPage from "./pages/PersonPage/PersonPage";
import ComparePage from "./pages/ComparePage/ComparePage";
import NemesesPage from "./pages/NemesesPage/NemesesPage";
import WhatPlacePage from "./pages/WhatPlacePage/WhatPlacePage";
import QualificationsPage from "./pages/QualificationsPage/QualificationsPage";
import UpcomingCompetitionsPage from "./pages/UpcomingCompetitionsPage/UpcomingCompetitionsPage";
import WrappedUsagePage from "./pages/WrappedUsagePage/WrappedUsagePage";
import Navbar, { type NavbarUserInfo } from "./components/Navbar/Navbar";
import { FaGithub } from "react-icons/fa";
import { getMetadata } from "./utils/utils";
import { SESSION_EXPIRED_EVENT, TOKEN_NAME, USER_INFO_NAME } from "./utils/request";
import toast from "react-hot-toast";
import type { ReactNode } from "react";

const WCA_CLIENT_ID = "CC0A_AtlCDiKhPUqo3Voh1ow-PWfHc_wHnUagPZFjJw";
const WCA_ORIGIN = "https://www.worldcubeassociation.org";
const REDIRECT_URI = window.location.origin + LOGIN_PATH;

function ProtectedPage({
  token,
  onLogin,
  children,
}: {
  token: string | null;
  onLogin: () => void;
  children: ReactNode;
}) {
  if (token) return children;

  return (
    <div className="mx-auto max-w-lg rounded-xl border border-gray-200 bg-white p-8 text-center shadow-sm">
      <h2 className="text-2xl font-bold text-gray-900">Login required</h2>
      <p className="mt-2 text-gray-500">
        Log in with your WCA account to use this tool.
      </p>
      <button
        onClick={onLogin}
        className="mt-6 rounded-lg bg-blue-500 px-5 py-2.5 font-medium text-white hover:bg-blue-600 cursor-pointer"
      >
        Login with WCA
      </button>
    </div>
  );
}

function CompetitionsTogetherRedirect() {
  const [legacy] = useSearchParams();
  const ids = [legacy.get("wca_id1"), legacy.get("wca_id2")].filter(Boolean).join(",");
  const tab = legacy.get("tab") || "competitions";
  const params = new URLSearchParams({ tab });
  if (ids) params.set("ids", ids);
  return <Navigate replace to={`/compare?${params}`} />;
}

function App() {
  const location = useLocation();
  const handledLogin = useRef<string | null>(null);
  const navigate = useNavigate();
  const [userInfo, setUserInfo] = useState<NavbarUserInfo | null>(getUserInfo());
  const [token, setToken] = useState<string | null>(getToken());
  const [exportDate, setExportDate] = useState<string | null>(null);

  useEffect(() => {
    // React can run the effect twice for the same visit in Strict Mode.
    if (location.pathname !== LOGIN_PATH || handledLogin.current === location.key) return;
    handledLogin.current = location.key;

    const finishLogin = async () => {
      let returnPath = "/";
      try {
        const login = consumeLogin(sessionStorage, new URL(window.location.href));
        if (!login) {
          toast.error("This login is no longer valid. Please log in again.");
          return;
        }
        returnPath = login.returnPath;
        const { status, data } = await loginWithWca(login.code, REDIRECT_URI);
        if (status !== 200 || !data?.userInfo || !data.token) {
          toast.error(data?.message || "Login failed");
          return;
        }
        setUserInfo(data.userInfo);
        setToken(data.token);
        toast.success("Successfully logged in");
      } catch {
        toast.error("Login failed. Please try again.");
      } finally {
        navigate(returnPath, { replace: true });
      }
    };
    void finishLogin();
  }, [location, navigate]);

  const handleWcaLogin = () => {
    try {
      const queryParams = new URLSearchParams({
        redirect_uri: REDIRECT_URI,
        scope: "public",
        response_type: "code",
        client_id: WCA_CLIENT_ID,
        state: startLogin(sessionStorage, new URL(window.location.href)),
      });
      window.location.href = `${WCA_ORIGIN}/oauth/authorize?${queryParams.toString()}`;
    } catch {
      toast.error("Could not start login. Check that browser storage is enabled.");
    }
  };

  const handleLogout = () => {
    logout();
    setUserInfo(null);
    setToken(null);
    toast.success("Logged out");
  };

  // Remount the pages with a different account so no editor or saved view carries over.
  useEffect(() => {
    const syncSession = () => {
      setToken(getToken());
      setUserInfo(getUserInfo());
    };
    const onStorage = ({ key }: StorageEvent) => {
      if (key === null || key === TOKEN_NAME || key === USER_INFO_NAME) syncSession();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("pageshow", syncSession);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("pageshow", syncSession);
    };
  }, []);

  // Several requests usually fail together, so the toast id shows the message once.
  useEffect(() => {
    const endSession = () => {
      setUserInfo(null);
      setToken(null);
      toast.error("Your session has expired. Log in again.", { id: SESSION_EXPIRED_EVENT });
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, endSession);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, endSession);
  }, []);

  useEffect(() => {
    const fetchExportDate = async () => {
      const metadata = await getMetadata();
      if (metadata && metadata.export_timestamp) {
        setExportDate(metadata.export_timestamp);
      } else {
        toast.error("Error fetching metadata");
      }
    };
    fetchExportDate();
  }, []);

  return (
    <div className="min-h-screen bg-gray-100 flex flex-col">
      <Navbar
        userInfo={userInfo}
        onLogin={handleWcaLogin}
        onLogout={handleLogout}
      />

      <main className="flex-grow w-full max-w-7xl mx-auto p-4">
        <Routes key={userInfo?.wcaUserId}>
          <Route path="/" element={(
            <ProtectedPage token={token} onLogin={handleWcaLogin}>
              <QueryPage token={token} />
            </ProtectedPage>
          )} />
          <Route path="/relations" element={(
            <ProtectedPage token={token} onLogin={handleWcaLogin}>
              <RelationsPage />
            </ProtectedPage>
          )} />
          <Route path="/competitions-together" element={<CompetitionsTogetherRedirect />} />
          <Route path="/achievements" element={(
            <ProtectedPage token={token} onLogin={handleWcaLogin}>
              <AchievementsPage />
            </ProtectedPage>
          )} />
          <Route path="/best-ever-ranks" element={(
            <ProtectedPage token={token} onLogin={handleWcaLogin}>
              <BestEverRanksPage />
            </ProtectedPage>
          )} />
          <Route path="/person" element={(
            <ProtectedPage token={token} onLogin={handleWcaLogin}>
              <PersonPage />
            </ProtectedPage>
          )} />
          <Route path="/compare" element={(
            <ProtectedPage token={token} onLogin={handleWcaLogin}>
              <ComparePage />
            </ProtectedPage>
          )} />
          <Route path="/nemeses" element={(
            <ProtectedPage token={token} onLogin={handleWcaLogin}>
              <NemesesPage />
            </ProtectedPage>
          )} />
          <Route path="/what-place" element={(
            <ProtectedPage token={token} onLogin={handleWcaLogin}>
              <WhatPlacePage />
            </ProtectedPage>
          )} />
          <Route path="/qualifications" element={(
            <ProtectedPage token={token} onLogin={handleWcaLogin}>
              <QualificationsPage />
            </ProtectedPage>
          )} />
          <Route path="/upcoming-competitions" element={(
            <ProtectedPage token={token} onLogin={handleWcaLogin}>
              <UpcomingCompetitionsPage />
            </ProtectedPage>
          )} />
          <Route path="/statistics" element={(
            <ProtectedPage token={token} onLogin={handleWcaLogin}>
              <StatisticsPage />
            </ProtectedPage>
          )} />
          {/* Not in the navbar: it is for one account, and only the backend knows which. */}
          <Route path="/wrapped-usage" element={(
            <ProtectedPage token={token} onLogin={handleWcaLogin}>
              <WrappedUsagePage />
            </ProtectedPage>
          )} />
          <Route path={LOGIN_PATH} element={<p>Logging in...</p>} />
        </Routes>
      </main>

      <footer className="bg-white shadow-inner">
        <div className="max-w-7xl mx-auto px-4 py-4 flex flex-col items-center justify-center gap-2 text-gray-600 text-sm">
          <a
            href="https://github.com/maxidragon/wca_db"
            target="_blank"
            rel="noopener noreferrer"
            className="text-gray-600 hover:text-gray-800"
          >
            <FaGithub size={40} />
          </a>
          <span className="text-center">
            Results until {new Date(exportDate || "").toLocaleString() || "N/A"}
          </span>
        </div>
      </footer>
    </div>
  );
}

export default App;
