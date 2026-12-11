import os
import pathlib

from hatchling.metadata.plugin.interface import MetadataHookInterface


class CustomMetadataHook(MetadataHookInterface):
    def update(self, metadata: dict) -> None:
        url = os.environ['GITHUB_SERVER_URL'] + '/' + os.environ['GITHUB_REPOSITORY']
        repo_root = pathlib.Path(__file__).parents[1]
        with open(repo_root / 'README.md') as rf:
            updated_readme = f'Official repository: <{url}>\n\n' + rf.read()
        with open(repo_root / 'plugin' / 'README.md', 'w') as wf:
            wf.write(updated_readme)
        metadata['readme'] = {
            'content-type': 'text/markdown',
            'text': updated_readme,
        }
