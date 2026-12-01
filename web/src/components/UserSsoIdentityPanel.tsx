import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Divider, Group, Stack, Text, TextInput } from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { loginOptions } from "../api/auth";
import {
  deleteUserSsoIdentity,
  getUserSsoIdentity,
  setUserSsoIdentity,
} from "../api/users";
import ConfirmActionModal from "./ConfirmActionModal";
import FormErrorAlert from "./FormErrorAlert";
import LoadingBlock from "./LoadingBlock";
import { saveErrorMessage } from "../utils/saveError";
import { showSuccessToast } from "../utils/toast";
import type { UserSsoIdentityResponse } from "../api/users";

const SUBJECT_PATTERN = /^[!-~]{1,255}$/;
type Identity = NonNullable<UserSsoIdentityResponse["identity"]>;

type PanelContentProps = {
  identity: Identity | null;
  identityLoading: boolean;
  identityError: boolean;
  optionsLoading: boolean;
  optionsError: boolean;
  optionsSuccess: boolean;
  providerLabel?: string;
  eligible: boolean;
  subject: string;
  setSubject: (value: string) => void;
  validSubject: boolean;
  assignmentPending: boolean;
  assignmentError: string | null;
  assign: () => void;
  remove: () => void;
};

function IdentityPanelContent(props: PanelContentProps) {
  const { t } = useTranslation();
  const providerEnabled = Boolean(props.providerLabel);
  if (props.identityLoading) return <LoadingBlock mih={72} />;
  if (props.identityError) return <FormErrorAlert>{t("users.ssoLoadFailed")}</FormErrorAlert>;
  if (props.identity) {
    return (
      <Stack gap="sm">
        <div>
          <Text size="xs" c="dimmed">{t("users.ssoIssuer")}</Text>
          <Text size="sm" style={{ overflowWrap: "anywhere" }}>{props.identity.issuer}</Text>
        </div>
        <div>
          <Text size="xs" c="dimmed">{t("users.ssoSubject")}</Text>
          <Text size="sm" ff="monospace" style={{ overflowWrap: "anywhere" }}>{props.identity.subject}</Text>
        </div>
        {!props.eligible ? (
          <Text size="sm" c="dimmed">{t("users.ssoAssignedIneligible")}</Text>
        ) : props.optionsError ? (
          <Text size="sm" c="dimmed">{t("users.ssoOptionsUnavailable")}</Text>
        ) : props.optionsSuccess && !providerEnabled ? (
          <Text size="sm" c="dimmed">{t("users.ssoDisabledAssigned")}</Text>
        ) : null}
        <Group justify="flex-start">
          <Button type="button" color="red" variant="light" onClick={props.remove}>
            {t("users.ssoRemove")}
          </Button>
        </Group>
      </Stack>
    );
  }
  if (providerEnabled && props.eligible) {
    return (
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (props.validSubject) props.assign();
        }}
        noValidate
      >
        <Stack gap="sm">
          <TextInput
            label={t("users.ssoSubject")}
            description={t("users.ssoSubjectHint", { label: props.providerLabel })}
            value={props.subject}
            onChange={(event) => props.setSubject(event.currentTarget.value)}
            maxLength={255}
            error={props.subject.length > 0 && !props.validSubject ? t("users.ssoSubjectInvalid") : undefined}
            spellCheck={false}
            autoComplete="off"
          />
          {props.assignmentError && <FormErrorAlert>{props.assignmentError}</FormErrorAlert>}
          <Group justify="flex-start">
            <Button type="submit" loading={props.assignmentPending} disabled={!props.validSubject}>
              {t("users.ssoAssign")}
            </Button>
          </Group>
        </Stack>
      </form>
    );
  }
  if (providerEnabled) return <Text size="sm" c="dimmed">{t("users.ssoAccountIneligible")}</Text>;
  if (props.optionsLoading) return <LoadingBlock mih={48} />;
  return (
    <Text size="sm" c="dimmed">
      {props.optionsError ? t("users.ssoOptionsUnavailable") : t("users.ssoDisabled")}
    </Text>
  );
}

export default function UserSsoIdentityPanel({
  userId,
  administrator,
  emailMfaEnabled,
}: {
  userId: number;
  administrator: boolean;
  emailMfaEnabled: boolean;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [subject, setSubject] = useState("");
  const [confirmingRemoval, setConfirmingRemoval] = useState(false);
  const [assignmentError, setAssignmentError] = useState<string | null>(null);
  const identityQuery = useQuery({
    queryKey: ["userSsoIdentity", userId],
    queryFn: () => getUserSsoIdentity(userId),
    retry: false,
  });
  const options = useQuery({ queryKey: ["loginOptions"], queryFn: loginOptions, retry: false, staleTime: 60_000 });
  const identity = identityQuery.data?.identity ?? null;

  const assignment = useMutation({
    mutationFn: () => setUserSsoIdentity(userId, subject),
    onSuccess: async () => {
      setSubject("");
      setAssignmentError(null);
      await queryClient.invalidateQueries({ queryKey: ["userSsoIdentity", userId] });
      showSuccessToast(t("users.toast.ssoAssigned"));
    },
    onError: (error) => {
      setAssignmentError(saveErrorMessage(error, t, {
        conflict: "users.ssoAssignmentConflict",
        failedStatus: "users.ssoAssignmentFailedStatus",
        failed: "users.ssoAssignmentFailedNetwork",
      }));
    },
  });
  const removal = useMutation({
    mutationFn: () => deleteUserSsoIdentity(userId),
    onSuccess: async () => {
      setConfirmingRemoval(false);
      await queryClient.invalidateQueries({ queryKey: ["userSsoIdentity", userId] });
      showSuccessToast(t("users.toast.ssoRemoved"));
    },
  });

  const providerEnabled = Boolean(options.data?.sso);
  const eligible = !administrator && !emailMfaEnabled;
  const validSubject = SUBJECT_PATTERN.test(subject);

  if (identityQuery.isSuccess && options.isSuccess && !identity && !providerEnabled) return null;

  return (
    <Stack gap="md">
      <Divider />
      <Stack gap={4}>
        <Text fw={600}>{t("users.ssoTitle")}</Text>
        <Text size="sm" c="dimmed">{t("users.ssoDescription")}</Text>
      </Stack>
      <IdentityPanelContent
        identity={identity}
        identityLoading={identityQuery.isLoading}
        identityError={identityQuery.isError}
        optionsLoading={options.isLoading}
        optionsError={options.isError}
        optionsSuccess={options.isSuccess}
        providerLabel={options.data?.sso?.label}
        eligible={eligible}
        subject={subject}
        setSubject={setSubject}
        validSubject={validSubject}
        assignmentPending={assignment.isPending}
        assignmentError={assignmentError}
        assign={() => {
          setAssignmentError(null);
          assignment.mutate();
        }}
        remove={() => setConfirmingRemoval(true)}
      />
      <ConfirmActionModal
        opened={confirmingRemoval}
        onClose={() => {
          setConfirmingRemoval(false);
          removal.reset();
        }}
        title={t("users.ssoRemoveTitle")}
        message={t("users.ssoRemoveBody")}
        cancelLabel={t("common.action.cancel")}
        confirmLabel={t("users.ssoRemove")}
        onConfirm={() => removal.mutate()}
        loading={removal.isPending}
        error={removal.isError ? saveErrorMessage(removal.error, t, {
          failedStatus: "users.ssoRemovalFailedStatus",
          failed: "users.ssoRemovalFailedNetwork",
        }) : null}
      />
    </Stack>
  );
}
