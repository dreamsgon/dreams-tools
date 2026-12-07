import SiteHeader from "@/components/site-header";
import "./privacy.css";

export const dynamic = "force-static";
export const metadata = {
  title: "Privacy | RPG Tools and Game Master OS",
  description: "What RPG Tools and the Game Master OS desktop app do with your data, including Google Drive sync.",
};

/*
 * The privacy policy Google's OAuth consent screen links to (Game Master OS's "Sign in with Google" for Drive sync,
 * desktop/google-drive.cjs). Keep it in step with what the desktop app asks Google for: only the drive.file scope.
 */
export default function Privacy() {
  return <main className="rpg-hub privacy-page">
    <SiteHeader />
    <article className="privacy">
      <h1>Privacy</h1>
      <p className="updated">Updated 7 December 2026</p>
      <p>This page covers RPG Tools (this website) and Game Master OS, the offline desktop app built from the same code. Both are a hobby project for running tabletop roleplaying campaigns. Nothing you store is sold, used for advertising, or shared with anyone you haven't shared it with yourself.</p>

      <h2>Game Master OS and Google Drive</h2>
      <p>Game Master OS keeps your campaigns, maps and pictures in a folder on your own computer. It has an optional <strong>Sync with Google Drive</strong> window that copies that data to your Google Drive and back, only when you click <strong>Sync now</strong>.</p>
      <ul>
        <li><strong>What it asks Google for.</strong> If you choose <strong>Sign in with Google</strong>, the app asks for one permission: to see, create and change only the files it makes itself in your Google Drive (Google calls this <code>drive.file</code>). It cannot see or open any other file in your Drive. It does not ask for your contacts, Gmail, calendar or anything else.</li>
        <li><strong>What it stores in your Drive.</strong> A folder called &quot;Game Master OS sync&quot; in My Drive, holding copies of your Game Master OS data and a list of those files with which computer last synced and when.</li>
        <li><strong>Where your sign-in is kept.</strong> On your computer only, encrypted for your Windows user account. It is not sent to us or to anyone other than Google. <strong>Sign out of Google</strong> in the sync window deletes it and tells Google to end it; you can also remove the app&apos;s access at <a href="https://myaccount.google.com/permissions">myaccount.google.com/permissions</a>.</li>
        <li><strong>Who sees the data.</strong> Your data goes directly between your computer and Google. It never passes through a server of ours, and we cannot see it. Your account&apos;s name or email is shown only in the app&apos;s own window, so you can tell which account it is syncing to.</li>
        <li><strong>Deleting it.</strong> Delete the &quot;Game Master OS sync&quot; folder in Google Drive at any time. The copy on your computer stays as it is.</li>
      </ul>
      <p>Game Master OS&apos;s use and transfer of information received from Google APIs follows the <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>, including the Limited Use requirements. Data from Google is used only to sync your own Game Master OS data, at your request, and for nothing else: not for advertising, not sold, not read by people, and not used to train AI models.</p>

      <h2>This website</h2>
      <p>If you make an account on RPG Tools, the site keeps your sign-in details (email address, and your name and picture if you add them) with its sign-in provider, and the campaigns, maps, pages and pictures you save in its storage, so you can open them again from any device. People you invite to a campaign can see what you share with them. Connections you set up yourself, such as Discord, GitHub or an AI provider key, are used only to do what you set them up for. You can download a backup of a campaign or delete it from the site at any time.</p>

      <h2>Questions</h2>
      <p>Open an issue at <a href="https://github.com/dreamsgon/dreams-tools/issues">github.com/dreamsgon/dreams-tools</a>.</p>
    </article>
  </main>;
}
