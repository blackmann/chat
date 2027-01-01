//! The rail's projects, ported from the GPUI workspace: adding one (from the
//! interface, `chat <folder>`, or an agent's `project_add`), its folders,
//! name and icon, moving and removing it. Saved in settings as they change.
use crate::state::Core;
use chat_core::model::{Project, ProjectId, folder_name, now_ms};
use chat_core::settings::ProjectEntry;
use std::path::{Path, PathBuf};

impl Core {
    /// Write the rail back to settings: paths, names and folders.
    pub fn save_projects(&mut self) {
        self.settings.projects = self.projects.iter().filter_map(Project::entry).collect();
        // Picks go with their project.
        let kept: Vec<PathBuf> = self.projects.iter().map(|p| PathBuf::from(p.key())).collect();
        self.settings.project_picks.retain(|path, _| kept.contains(path));
        self.settings.project_agents.retain(|path, _| kept.contains(path));
        let _ = self.settings.save();
        self.settings_changed();
        self.projects_changed();
    }

    /// The project already on the rail with these folders: the same main one,
    /// and the same others in any order.
    fn same_project(&self, folders: &[PathBuf]) -> Option<usize> {
        let sorted = |others: &[PathBuf]| {
            let mut others = others.to_vec();
            others.sort();
            others
        };
        let (main, others) = folders.split_first()?;
        let others = sorted(others);
        self.projects.iter().position(|p| p.path.as_ref() == Some(main) && sorted(&p.folders) == others)
    }

    /// Where the project with exactly these folders is on the rail, put there
    /// (based in the first) if it wasn't, which the flag says.
    pub fn ensure_project(&mut self, mut folders: Vec<PathBuf>, typed_name: &str) -> Option<(usize, bool)> {
        if folders.is_empty() {
            return None;
        }
        if let Some(existing) = self.same_project(&folders) {
            return Some((existing, false));
        }
        let path = folders.remove(0);
        let name = (!typed_name.is_empty() && typed_name != folder_name(&path)).then(|| typed_name.to_string());
        // Threads are filed under the main folder: one another project is
        // based in too gets its own place, so the two don't mix.
        let shared = self.projects.iter().any(|p| p.path.as_ref() == Some(&path));
        let key = shared.then(|| format!("{}#{}", path.display(), now_ms()));
        let mut project = Project::open(ProjectEntry { path, name, folders, key, icon: None });
        // A folder added back keeps the threads it had.
        if let Some(store) = &self.store {
            project.threads = store.load(&project, &self.settings.agents, self.settings.agent, &mut self.next_thread);
        }
        self.projects.push(project);
        self.save_projects();
        Some((self.projects.len() - 1, true))
    }

    /// Put a project on the rail from the interface, or find the one with
    /// exactly these folders. Says its id.
    pub fn add_project(&mut self, folders: Vec<PathBuf>, name: &str) -> Result<ProjectId, String> {
        let mut found: Vec<PathBuf> = Vec::new();
        for folder in folders {
            if !folder.is_dir() {
                return Err(format!("{} is not a folder.", folder.display()));
            }
            if !found.contains(&folder) {
                found.push(folder);
            }
        }
        let (index, _) = self.ensure_project(found, name.trim()).ok_or("Pick a folder for the project.")?;
        Ok(self.projects[index].id)
    }

    /// Open `path` as a project, as `chat <folder>` from a terminal does: the
    /// project with just this folder, added if it isn't there. Canonical, so
    /// `chat .` and `chat ~/code/app` name the same project.
    pub fn open_folder(&mut self, path: PathBuf) -> Option<ProjectId> {
        let folders = canonical(vec![path]).ok()?;
        let (index, _) = self.ensure_project(folders, "")?;
        Some(self.projects[index].id)
    }

    /// `project_add`: an agent puts a project on the rail, or finds the one
    /// with exactly these folders already there. The person stays where they are.
    pub fn add_project_for_agent(&mut self, folders: Vec<PathBuf>, name: &str) -> Result<serde_json::Value, String> {
        let found = canonical(folders)?;
        let (index, added) = self.ensure_project(found, name).ok_or("`folders` takes 1 to 20 folders.")?;
        let project = &self.projects[index];
        let folders: Vec<String> = project.path.iter().chain(&project.folders).map(|f| f.display().to_string()).collect();
        Ok(serde_json::json!({"project": project.name, "folders": folders, "added": added}))
    }

    /// Add folders to a project. Its agents are told about them from their next session on.
    pub fn add_folders(&mut self, project: ProjectId, paths: Vec<PathBuf>) {
        let Some(p) = self.projects.iter_mut().find(|p| p.id == project && p.path.is_some()) else { return };
        for path in paths {
            if !p.roots().contains(&path) {
                p.folders.push(path);
            }
        }
        self.save_projects();
    }

    pub fn remove_folder(&mut self, project: ProjectId, folder: &Path) {
        let Some(p) = self.projects.iter_mut().find(|p| p.id == project) else { return };
        p.folders.retain(|f| f != folder);
        self.save_projects();
    }

    /// Give a project a picture on the rail, or take it back to its initials.
    pub fn set_project_icon(&mut self, project: ProjectId, icon: Option<PathBuf>) {
        let Some(p) = self.projects.iter_mut().find(|p| p.id == project) else { return };
        p.icon_drawn = icon.as_deref().and_then(chat_core::project_icon::drawable);
        // A picture that can't be drawn would only leave the initials, so it isn't kept.
        p.icon = icon.filter(|_| p.icon_drawn.is_some());
        self.save_projects();
    }

    /// Keep the typed name; an empty one goes back to the folder's.
    pub fn rename_project(&mut self, project: ProjectId, name: &str) {
        let Some(p) = self.projects.iter_mut().find(|p| p.id == project && p.path.is_some()) else { return };
        let name = name.trim();
        p.name = match (&p.path, name.is_empty()) {
            (Some(path), true) => folder_name(path),
            _ => name.to_string(),
        };
        self.save_projects();
    }

    /// Move a project to another place on the rail. Chats stay first.
    pub fn move_project(&mut self, project: ProjectId, to: usize) {
        let Some(from) = self.project_index(project) else { return };
        let len = self.projects.len();
        if from == to || from == 0 || to == 0 || to >= len {
            return;
        }
        let moved = self.projects.remove(from);
        self.projects.insert(to, moved);
        self.save_projects();
    }

    /// Take a project off the rail. Its threads stay in the store, so adding
    /// the folder back brings them back. Chats can't be removed. Its agents
    /// are stopped with it.
    pub fn remove_project(&mut self, project: ProjectId) {
        let Some(index) = self.project_index(project).filter(|&i| i > 0 && self.projects[i].path.is_some()) else { return };
        // Everything it has goes to disk before it goes.
        self.save_now();
        let gone = self.projects.remove(index);
        let ids: std::collections::HashSet<usize> = gone.threads.iter().map(|t| t.id).collect();
        // Dropping the sessions stops its agents.
        drop(gone);
        self.live.retain(|id| !ids.contains(id));
        self.returns.remove(&project);
        self.watched.retain(|id, _| !ids.contains(id));
        for place in self.windows.values_mut() {
            if place.project == Some(project) {
                *place = crate::state::Place { active: place.active, ..Default::default() };
            }
        }
        self.save_projects();
    }

    /// Pictures a project could use for its icon, best guess first.
    pub fn icon_suggestions(&self, project: ProjectId) -> Vec<chat_core::project_icon::Suggestion> {
        self.projects.iter().find(|p| p.id == project).map(|p| chat_core::project_icon::suggest(&p.roots())).unwrap_or_default()
    }

    /// Instruction files agents conventionally read: the project's own, then the
    /// ones in the home folder that Claude Code and Codex read for every project.
    pub fn instruction_files(&self, project: ProjectId) -> Vec<(PathBuf, &'static str)> {
        let root = self.projects.iter().find(|p| p.id == project).and_then(|p| p.path.clone());
        let home = chat_core::paths::home();
        let local = root.iter().flat_map(|r| ["AGENTS.md", "CLAUDE.md", "CLAUDE.local.md", ".claude/CLAUDE.md"].map(|name| (r.join(name), "project")));
        let global = home.into_iter().flat_map(|h| [(h.join(".claude/CLAUDE.md"), "global · Claude"), (h.join(".codex/AGENTS.md"), "global · Codex")]);
        local.chain(global).filter(|(path, _)| path.is_file()).collect()
    }
}

/// Folders as `chat <folder>` makes them, canonical, so one folder is one
/// project; each must be one.
fn canonical(folders: Vec<PathBuf>) -> Result<Vec<PathBuf>, String> {
    let mut found: Vec<PathBuf> = Vec::new();
    for folder in folders {
        if !folder.is_dir() {
            return Err(format!("{} is not a folder.", folder.display()));
        }
        let folder = dunce::canonicalize(&folder).unwrap_or(folder);
        if !found.contains(&folder) {
            found.push(folder);
        }
    }
    Ok(found)
}
