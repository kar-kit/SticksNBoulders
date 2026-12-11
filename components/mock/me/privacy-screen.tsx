"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ME_DOCS } from "@/lib/mock/me-data";
import {
  BookIcon,
  CheckCircleIcon,
  DocIcon,
  DownloadIcon,
  HeartIcon,
  MailIcon,
  ShieldIcon,
  TrashIcon,
} from "./me-icons";
import { Group, NavRow, SubHeader, SwitchRow, ValueRow } from "./me-ui";
import { IconTile } from "./me-icons";

/** /mock/me/privacy */
export function PrivacyScreen() {
  const [consent, setConsent] = useState(true);
  const [exported, setExported] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  return (
    <div className="pt-8 flex flex-1 flex-col gap-5 pb-6">
      <SubHeader title="Privacy and data" />

      <Group
        label="Health data consent"
        note="Required to create an account. You can withdraw at any time, and your account is closed if you do."
      >
        <SwitchRow
          icon={<HeartIcon />}
          label="Store my training and bodyweight"
          hint="Used to run your programme and show your coach."
          checked={consent}
          onChange={setConsent}
          status={
            consent ? (
              <span className="text-success">On · Consent given {ME_DOCS.terms.replace("Accepted ", "")}</span>
            ) : (
              <span className="text-danger-line">Off · Consent withdrawn</span>
            )
          }
        />
      </Group>

      <Group label="Terms and Privacy Policy">
        <ValueRow icon={<DocIcon />} label="Terms of Service" value={ME_DOCS.terms} />
        <ValueRow icon={<ShieldIcon />} label="Privacy Policy" value={ME_DOCS.privacy} />
        <ValueRow icon={<CheckCircleIcon />} label="Age" value={ME_DOCS.age} />
      </Group>

      <Group label="Your data">
        <div className="flex flex-col gap-3 px-3.5 py-3">
          <div className="flex items-center gap-3">
            <IconTile>
              <DownloadIcon />
            </IconTile>
            <span className="flex flex-col gap-0.5">
              <span className="text-body">Export your training log</span>
              <span className="text-caption text-muted">A CSV of every set you have logged.</span>
            </span>
          </div>
          <Button variant="secondary" block className="gap-2" onClick={() => setExported(true)}>
            <DownloadIcon width={18} height={18} />
            {exported ? "Export ready (sample)" : "Export training log"}
          </Button>
        </div>
      </Group>

      <Group label="Help">
        <NavRow icon={<MailIcon />} href="/mock/me/privacy" label="Email support" />
        <NavRow icon={<BookIcon />} href="/mock/me/privacy" label="Guides" />
      </Group>

      <Group>
        {confirmDelete ? (
          <div role="alert" className="flex flex-col gap-3 px-3.5 py-3">
            <p className="m-0 text-body">
              This would delete your account and all training. Nothing is deleted in this mock-up.
            </p>
            <div className="flex gap-3">
              <Button block variant="secondary" onClick={() => setConfirmDelete(false)}>
                Keep account
              </Button>
              <Button block variant="danger" onClick={() => setConfirmDelete(false)}>
                Delete
              </Button>
            </div>
          </div>
        ) : (
          <NavRow
            icon={<TrashIcon />}
            danger
            label="Delete account"
            onClick={() => setConfirmDelete(true)}
          />
        )}
      </Group>
    </div>
  );
}
