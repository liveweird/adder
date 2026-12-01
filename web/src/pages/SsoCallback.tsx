import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link as RouterLink, useLocation, useNavigate } from "react-router-dom";
import { Anchor, Stack } from "@mantine/core";
import { ApiError } from "../api/http";
import { exchangeSsoCode, SessionChangedError, ssoReturnLocation } from "../api/auth";
import { getToken, persistSession } from "../api/session";
import AuthCard from "../components/AuthCard";
import FormErrorAlert from "../components/FormErrorAlert";
import LoadingBlock from "../components/LoadingBlock";
import { notifyAuthChange } from "../auth";
import { saveErrorMessage } from "../utils/saveError";

/** Consumes the fragment handoff exactly once, including under React StrictMode. */
export default function SsoCallback() {
  const { t } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const [code] = useState(() => new URLSearchParams(location.hash.slice(1)).get("code") ?? "");
  const [alreadySignedIn] = useState(() => Boolean(getToken()));
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    if (!started.current) {
      started.current = true;
      navigate({ pathname: location.pathname }, { replace: true });
      if (alreadySignedIn) {
        ssoReturnLocation(true);
        navigate("/", { replace: true });
      } else if (code) {
        exchangeSsoCode(code).then(
          (session) => {
            if (!mounted.current) return;
            const destination = ssoReturnLocation(true) ?? "/";
            persistSession(session);
            notifyAuthChange();
            // The provider flow already crossed a top-level navigation. A native replace keeps
            // this one-time callback out of history and cannot be undone by SessionBoundary's
            // synchronous identity remount.
            window.location.replace(destination);
          },
          (err: unknown) => {
            if (!mounted.current) return;
            if (err instanceof SessionChangedError) {
              navigate("/login", { replace: true });
              return;
            }
            setError(
              err instanceof ApiError && err.status === 401
                ? t("auth.ssoLinkInvalid")
                : err instanceof ApiError && err.status === 429
                  ? t("auth.ssoExchangeThrottled")
                  : saveErrorMessage(err, t, { failed: "auth.ssoCallbackFailed" }),
            );
          },
        );
      }
    }
    return () => { mounted.current = false; };
  }, [alreadySignedIn, code, location.pathname, navigate, t]);

  const failure = error ?? (code || alreadySignedIn ? null : t("auth.ssoLinkInvalid"));
  return (
    <AuthCard title={t("auth.ssoCallbackTitle")}>
      {failure ? (
        <Stack>
          <FormErrorAlert>{failure}</FormErrorAlert>
          <Anchor component={RouterLink} to="/login" size="sm" ta="center">
            {t("auth.backToSignIn")}
          </Anchor>
        </Stack>
      ) : (
        <LoadingBlock mih={100} />
      )}
    </AuthCard>
  );
}
