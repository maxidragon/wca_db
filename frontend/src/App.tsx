import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Navigate, Routes, Route, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { getUserInfo, loginWithWca, logout, subscribeSession } from "./utils/wcaAuth";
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
import Navbar from "./components/Navbar/Navbar";
import { FaGithub } from "react-icons/fa";
import { getMetadata } from "./utils/utils";
import { SESSION_EXPIRED_EVENT } from "./utils/request";
import toast from "react-hot-toast";

const WCA_CLIENT_ID = "CC0A_AtlCDiKhPUqo3Voh1ow-PWfHc_wHnUagPZFjJw";
const WCA_ORIGIN = "https://www.worldcubeassociation.org";
const REDIRECT_URI = window.location.origin + LOGIN_PATH;

function LoginForm({ onLogin }: { onLogin: (remember: boolean) => void }) {
  const [remember, setRemember] = useState(false);
  return (
    <div className="mx-auto max-w-lg rounded-xl border border-gray-200 bg-white p-8 text-center shadow-sm">
      <h2 className="text-2xl font-bold text-gray-900">Login required</h2>
      <p className="mt-2 text-gray-600">Log in with your WCA account to use this tool.</p>
      <p className="mt-3 text-sm text-gray-600" id="cookie-notice">
        By default, a cookie keeps you signed in for this browser session.
        Logging out removes the cookie.
      </p>
      <label className="mt-5 flex items-center justify-center gap-2 text-sm text-gray-800 cursor-pointer">
        <input
          id="remember-login"
          type="checkbox"
          aria-describedby="cookie-notice"
          checked={remember}
          onChange={(event) => setRemember(event.target.checked)}
        />
        Keep me signed in for 7 days on this device
      </label>
      <button
        onClick={() => onLogin(remember)}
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
  const userInfo = useSyncExternalStore(subscribeSession, getUserInfo);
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
        await loginWithWca(login.code, REDIRECT_URI, login.remember);
        toast.success("Successfully logged in");
      } catch {
        toast.error("Login failed. Please try again.");
      } finally {
        navigate(returnPath, { replace: true });
      }
    };
    void finishLogin();
  }, [location, navigate]);

  const handleWcaLogin = (remember: boolean) => {
    try {
      const queryParams = new URLSearchParams({
        redirect_uri: REDIRECT_URI,
        scope: "public",
        response_type: "code",
        client_id: WCA_CLIENT_ID,
        state: startLogin(sessionStorage, new URL(window.location.href), remember),
      });
      window.location.href = `${WCA_ORIGIN}/oauth/authorize?${queryParams.toString()}`;
    } catch {
      toast.error("Could not start login. Check that browser storage is enabled.");
    }
  };

  const handleLogout = async () => {
    try {
      await logout();
      toast.success("Logged out");
    } catch {
      toast.error("Logout failed. Please try again.");
    }
  };

  // Several requests usually fail together, so the toast id shows the message once.
  useEffect(() => {
    const endSession = () => {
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

  const checkingLogin = location.pathname === LOGIN_PATH || userInfo === undefined;

  return (
    <div className="min-h-screen bg-gray-100 flex flex-col">
      <Navbar
        userInfo={checkingLogin ? undefined : userInfo}
        onLogin={() => document.getElementById("remember-login")?.focus()}
        onLogout={handleLogout}
      />

      <main className="flex-grow w-full max-w-7xl mx-auto p-4">
        {checkingLogin ? (
          <p role="status">Checking login…</p>
        ) : !userInfo ? (
          <LoginForm onLogin={handleWcaLogin} />
        ) : (
          <Routes key={userInfo.wcaUserId}>
            <Route path="/" element={<QueryPage />} />
            <Route path="/relations" element={<RelationsPage />} />
            <Route path="/competitions-together" element={<CompetitionsTogetherRedirect />} />
            <Route path="/achievements" element={<AchievementsPage />} />
            <Route path="/best-ever-ranks" element={<BestEverRanksPage />} />
            <Route path="/person" element={<PersonPage />} />
            <Route path="/compare" element={<ComparePage />} />
            <Route path="/nemeses" element={<NemesesPage />} />
            <Route path="/what-place" element={<WhatPlacePage />} />
            <Route path="/qualifications" element={<QualificationsPage />} />
            <Route path="/upcoming-competitions" element={<UpcomingCompetitionsPage />} />
            <Route path="/statistics" element={<StatisticsPage />} />
            {/* Not in the navbar: it is for one account, and only the backend knows which. */}
            <Route path="/wrapped-usage" element={<WrappedUsagePage />} />
          </Routes>
        )}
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
