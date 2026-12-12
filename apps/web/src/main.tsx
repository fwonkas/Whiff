import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createApiClient } from "@rl/api-contract";
import { AuthGate } from "./components/LoginPage.tsx";
import { SharedPage, sharedTokenFrom } from "./routes/SharedPage.tsx";
import { ApiProvider } from "./lib/api.tsx";
import { makeRouter } from "./router.tsx";
import "./styles.css";

const queryClient = new QueryClient({
  // Data only changes when a session is saved, and the live feed invalidates then.
  defaultOptions: { queries: { staleTime: 5 * 60_000, refetchOnWindowFocus: false } },
});
const router = makeRouter(queryClient);
// A share link (/s/<token>) is its own small page: no sign-in, no app around it.
const sharedToken = sharedTokenFrom(window.location.pathname);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {sharedToken ? (
      <SharedPage token={sharedToken} />
    ) : (
      <ApiProvider client={createApiClient()}>
        <QueryClientProvider client={queryClient}>
          <AuthGate>
            <RouterProvider router={router} />
          </AuthGate>
        </QueryClientProvider>
      </ApiProvider>
    )}
  </StrictMode>,
);
