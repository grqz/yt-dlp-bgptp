import os
import pathlib

from hatchling.metadata.plugin.interface import MetadataHookInterface


class CustomMetadataHook(MetadataHookInterface):
    def update(self, metadata: dict) -> None:
        url = os.environ['GITHUB_SERVER_URL'] + os.environ['GITHUB_REPOSITORY']
        repo_root = pathlib.Path(__file__).parents[1]
        with open(repo_root / 'README.md') as rf:
            metadata['readme'] = {
                'content-type': 'text/markdown',
                'text': f'Official repository: <{url}>\n\n' + rf.read(),
            }
