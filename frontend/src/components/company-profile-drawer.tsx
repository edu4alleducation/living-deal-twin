"use client";

import { useEffect, useRef } from "react";

import { CompanyProfileContent } from "@/components/company-profile-workspace";
import { Icon } from "@/components/ui";

import styles from "./company-profile-drawer.module.css";

export function CompanyProfileDrawer({ companyId, companyName, onClose }: {
  companyId: string;
  companyName: string;
  onClose: () => void;
}) {
  const drawerRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const drawer = drawerRef.current;
    if (drawer && !drawer.open) drawer.showModal();
  }, [companyId]);

  return (
    <dialog
      ref={drawerRef}
      className={styles.drawer}
      aria-label={companyName}
      onClose={event => {
        if (event.target === event.currentTarget) onClose();
      }}
      onClick={event => {
        if (event.target === event.currentTarget) drawerRef.current?.close();
      }}
    >
      <header className={styles.drawerHeader}>
        <span>伙伴详情</span>
        <button
          type="button"
          className={styles.drawerClose}
          aria-label="关闭伙伴详情"
          onClick={() => drawerRef.current?.close()}
        >
          <Icon name="close" size={19} />
        </button>
      </header>
      <div className={styles.drawerBody}>
        <CompanyProfileContent key={companyId} companyId={companyId} compact />
      </div>
    </dialog>
  );
}
